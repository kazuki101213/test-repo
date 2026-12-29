-- 売れて30日たったAmazonの出品の削除：対象の選び方、スイッチ、記録。
begin;
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
do $$ begin
  if (select enabled from app.amazon_listing_cleanup_settings) then raise exception 'スイッチは最初は切れていること'; end if;
end $$;

-- 11月と12月に売れた分は、翌年2月1日まで消さない。ほかの月は30日
do $$ begin
  if app.amazon_return_window_closed('2026-11-01','2027-01-31') or app.amazon_return_window_closed('2026-12-31','2027-01-31')
    or not app.amazon_return_window_closed('2026-11-01','2027-02-01') or not app.amazon_return_window_closed('2026-12-31','2027-02-01')
    or app.amazon_return_window_closed('2026-10-31','2026-11-29') or not app.amazon_return_window_closed('2026-10-31','2026-11-30')
    or app.amazon_return_window_closed('2027-01-01','2027-01-30') or not app.amazon_return_window_closed('2027-01-01','2027-01-31')
    then raise exception '返品期間の判定が違います'; end if;
end $$;
-- 以下は選び方そのものの確認。流す日で結果が変わらないよう、返品期間の判定をこのテストの中だけ「過ぎた」にする
create or replace function app.amazon_return_window_closed(p_sold_on date, p_today date default (now() at time zone 'Asia/Tokyo')::date)
returns boolean language sql stable set search_path = '' as $$ select p_sold_on <> date '2000-11-15' $$;

insert into app.items(lot_seq, purchaser_id, deliverer_id, purchased_at, title, cost_amount, marketplace, sales_channel, asin)
select n, (select id from app.staff where code='AA'), (select id from app.staff where code='DD'), current_date-90, 'cleanup fixture', 100, 'メルカリ', 'FBA2', 'B00TEST'||lpad((n-998900)::text,3,'0')
from generate_series(998901, 998909) n;
update app.items set sold_on=(now() at time zone 'Asia/Tokyo')::date-30, sold_price=1000, payout_amount=900 where lot_seq between 998901 and 998909;
-- 2: 29日しかたっていない  3: 売上と結び付いていない  4: Amazon1  5: 返金ありで返品が未登録  6: 同じ通し番号に売れていない商品  7: 返品が未登録  8: SKUが別の商品の昔のSKU
update app.items set sold_on=sold_on+1 where lot_seq=998902;
update app.items set sales_channel='FBA1' where lot_seq=998904;
update app.items set amazon_refund_amount=-500 where lot_seq=998905;
insert into app.items(lot_seq, purchaser_id, deliverer_id, purchased_at, title, cost_amount, marketplace, sales_channel, asin)
values (998906, (select id from app.staff where code='AA'), (select id from app.staff where code='DD'), current_date-80, 'cleanup sibling', 100, 'メルカリ', 'FBA2', 'B00TEST006');
insert into app.amazon_sale_matches(item_id, account_key, transaction_id, sku, sold_on, sold_price, payout_amount, applied_by)
select id, 'cleanup-test', 'T'||lot_seq, sku, sold_on, 1000, 900, '11111111-1111-1111-1111-111111111111' from app.items where lot_seq between 998901 and 998909 and lot_seq<>998903 and sold_on is not null;
insert into app.amazon_fba_return_sync(account_id, import_from) values ('amazon-2', current_date) on conflict do nothing;
insert into app.amazon_fba_customer_returns(account_id, amazon_order_id, source_sku, returned_on, quantity, lpn, source_item_id)
select 'amazon-2', '111-1111111-1111111', sku, current_date, 1, 'LPNTEST', id from app.items where lot_seq=998907;
insert into app.item_sku_aliases(sku, item_id)
select i.sku, (select id from app.items where lot_seq=998901) from app.items i where i.lot_seq=998908;
insert into app.item_sku_aliases(sku, item_id) select 'CLEANUP-OLD-SKU', id from app.items where lot_seq=998909;

do $$ declare got text; begin
  select string_agg(distinct i.lot_seq::text, ',' order by i.lot_seq::text) into got
  from app.amazon_listing_cleanup_candidates(200) c join app.items i on i.id=c.item_id where i.lot_seq between 998901 and 998909;
  if got is distinct from '998901,998909' then raise exception '対象の選び方が違います: %', got; end if;
  if not exists (select 1 from app.amazon_listing_cleanup_candidates(200) where sku='CLEANUP-OLD-SKU') then raise exception '前のSKUも対象にすること'; end if;
end $$;

set local role authenticated;
do $$ begin
  begin perform app.amazon_listing_cleanup_candidates(1); raise exception 'authenticated could read';
  exception when insufficient_privilege then null; end;
end $$;

set local role service_role;
do $$ declare c record; begin
  select * into c from app.amazon_listing_cleanup_candidates(200) where sku='CLEANUP-OLD-SKU';
  if app.record_amazon_listing_cleanup(c.item_id, c.sku, 'requested') then raise exception 'スイッチが切れている間は送らないこと'; end if;
end $$;
reset role;
update app.amazon_listing_cleanup_settings set enabled=true;
set local role service_role;
do $$ declare c record; begin
  select * into c from app.amazon_listing_cleanup_candidates(200) where sku='CLEANUP-OLD-SKU';
  if not app.record_amazon_listing_cleanup(c.item_id, c.sku, 'requested') then raise exception '対象を送れません'; end if;
  if not exists (select 1 from app.amazon_listing_cleanup_candidates(200) where sku=c.sku) then raise exception '結果待ちは次の回に確かめ直すこと'; end if;
  if not app.record_amazon_listing_cleanup(c.item_id, c.sku, 'absent') then raise exception '記録できません'; end if;
  if (select state from app.amazon_listing_cleanups where sku=c.sku) <> 'deleted' then raise exception '送ったあとに無くなったら deleted'; end if;
  if exists (select 1 from app.amazon_listing_cleanup_candidates(200) where sku=c.sku) then raise exception '終わったものは出さないこと'; end if;
  if app.record_amazon_listing_cleanup(c.item_id, 'NOT-A-CANDIDATE', 'requested') then raise exception '対象でないSKUを送れてしまう'; end if;
  perform app.finish_amazon_listing_cleanup('{}'::jsonb, 'テストの失敗');
  if (select last_error from app.amazon_listing_cleanup_settings) is distinct from 'テストの失敗' then raise exception '失敗を残すこと'; end if;
end $$;
rollback;
