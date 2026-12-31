-- 2026-12-31 ユーザー指示：Amazonの利益は「比率」で出さない。売れた値段・変えた値段でAmazonの手数料API（SP-API）から手数料を取り、
--   振込想定金額 ＝ 売値 − Amazonの手数料 − 500円 で計算する（メルカリ・ヤフオクの計算は変えない。Amazonだけ）。
--   1. 出品中：拡張機能・アプリでAmazonの価格を変えた記録（app.amazon_price_updates）を合図に、その商品だけ1回取り直す。
--   2. 売れた時：実際に売れた値段で取り直し、仕入れ（付属品込み）を引いた利益を「売れました」の通知・取引中の利益・日別売上に使う。
--   3. トランザクションの確定後：今までどおり実際の振込金額に置き換わる（ここでは触らない）。
-- DBからは手数料APIを呼べないので、Edge関数 amazon-sale-notices（5分ごと）が、ここにたまった確認だけを1件ずつ取り直す。
-- 何もたまっていなければAPIは呼ばない（ずっと見に行く巡回は作らない）。

alter table app.sale_notices add column if not exists payout_estimate bigint;
comment on column app.sale_notices.payout_estimate is 'Amazonの注文：売れた値段でAmazonの手数料APIから出した振込想定金額（売値−手数料−500円）';

create table app.amazon_payout_checks (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references app.items(id) on delete cascade,
  notice_id uuid references app.sale_notices(id) on delete cascade,
  -- sale：売れた／price_change：Amazonの価格を変えた／recheck：古い金額の見直し
  reason text not null check (reason in ('sale', 'price_change', 'recheck')),
  price bigint not null check (price between 1 and 999999999),
  requested_at timestamptz not null default clock_timestamp(),
  next_try_at timestamptz not null default now(),
  attempts integer not null default 0,
  done_at timestamptz,
  result text check (result in ('applied', 'skipped', 'failed')),
  old_price bigint,
  old_payout bigint,
  new_payout bigint,
  last_error text
);
comment on table app.amazon_payout_checks is 'Amazonの手数料APIで振込想定金額を取り直す待ちと、直した記録（前と後の金額）';
create index amazon_payout_checks_waiting on app.amazon_payout_checks (next_try_at) where done_at is null;
create index amazon_payout_checks_item on app.amazon_payout_checks (item_id, requested_at desc);
create index amazon_payout_checks_notice on app.amazon_payout_checks (notice_id) where notice_id is not null;
alter table app.amazon_payout_checks enable row level security;
revoke all on app.amazon_payout_checks from public, anon, authenticated;

-- 待っている確認が、今もその商品に当てはまるか。
create or replace function app.amazon_payout_check_valid(c app.amazon_payout_checks)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (
    select 1 from app.items i
     where i.id = c.item_id and i.sold_on is null and i.asin is not null
       and app.sales_channel_family(i.sales_channel) in ('FBA', '自己発送')
       and case c.reason
         when 'sale' then i.status = '取引中'
           and exists (select 1 from app.sale_notices n where n.id = c.notice_id and n.cancelled_at is null)
         when 'price_change' then i.status = '出品中'
           and not exists (select 1 from app.amazon_payout_checks later
             where later.item_id = c.item_id and later.reason = 'price_change' and later.requested_at > c.requested_at)
         -- 出品前の商品は販売想定価格を変えない（変えるとAmazonの出品価格まで動くため、振込想定金額だけ直す）。
         else i.status in ('出品中', '取引中')
           or (i.status not in ('販売済', '返品処理') and i.planned_price = c.price)
       end);
$$;
revoke all on function app.amazon_payout_check_valid(app.amazon_payout_checks) from public, anon, authenticated;

-- 次に取り直す1件を渡す。渡した時点で次の再試行を先に延ばすので、同じ物を同時に2回呼ばない。
create or replace function app.claim_amazon_payout_check()
returns table(id uuid, asin text, sku text, price bigint, fba boolean, account_id text)
language plpgsql security definer set search_path to '' as $$
declare c app.amazon_payout_checks;
begin
  loop
    select w.* into c from app.amazon_payout_checks w
     where w.done_at is null and w.next_try_at <= now()
     order by (w.reason = 'sale') desc, (w.reason = 'price_change') desc, w.requested_at, w.id
     limit 1 for update skip locked;
    if c.id is null then return; end if;
    if app.amazon_payout_check_valid(c) then exit; end if;
    update app.amazon_payout_checks w set done_at = clock_timestamp(), result = 'skipped' where w.id = c.id;
  end loop;
  update app.amazon_payout_checks w
     set attempts = w.attempts + 1, next_try_at = now() + make_interval(mins => 10 * (w.attempts + 1))
   where w.id = c.id;
  return query
    select c.id, btrim(i.asin::text), coalesce(l.sku, i.sku), c.price,
      app.sales_channel_family(i.sales_channel) = 'FBA',
      coalesce(l.account_id, case when i.sales_channel::text like '%1' then 'amazon-1' else 'amazon-2' end)
    from app.items i
    left join lateral (select s.sku, s.account_id from app.amazon_listing_submissions s
      where s.item_id = i.id and s.state = 'verified' and s.asin = btrim(i.asin::text) and s.sales_channel = i.sales_channel
      order by s.created_at desc limit 1) l on true
    where i.id = c.item_id;
end $$;
revoke all on function app.claim_amazon_payout_check() from public, anon, authenticated;
grant execute on function app.claim_amazon_payout_check() to service_role;

-- 取り直した金額を商品（と売れた通知）に入れる。取れなかった時は記録だけ残し、次の回にもう一度取る（8回まで）。
create or replace function app.finish_amazon_payout_check(p_id uuid, p_payout bigint, p_error text default null)
returns boolean language plpgsql security definer set search_path to '' as $$
declare c app.amazon_payout_checks; item app.items;
begin
  select w.* into c from app.amazon_payout_checks w where w.id = p_id and w.done_at is null for update;
  if c.id is null then return false; end if;
  if p_payout is null or p_payout < 0 or p_payout > c.price then
    update app.amazon_payout_checks w
       set last_error = left(coalesce(p_error, '手数料の見積もりを確認できませんでした'), 300),
           done_at = case when w.attempts >= 8 then clock_timestamp() end,
           result = case when w.attempts >= 8 then 'failed' end
     where w.id = c.id;
    return false;
  end if;
  select i.* into item from app.items i where i.id = c.item_id for update;
  if not app.amazon_payout_check_valid(c) then
    update app.amazon_payout_checks w set done_at = clock_timestamp(), result = 'skipped' where w.id = c.id;
    return false;
  end if;
  update app.items i set planned_price = c.price, planned_payout = p_payout
   where i.id = c.item_id and (i.planned_price is distinct from c.price or i.planned_payout is distinct from p_payout);
  if c.notice_id is not null then
    update app.sale_notices n set payout_estimate = p_payout where n.id = c.notice_id;
  end if;
  update app.amazon_payout_checks w
     set done_at = clock_timestamp(), result = 'applied', last_error = null,
         old_price = item.planned_price, old_payout = item.planned_payout, new_payout = p_payout
   where w.id = c.id;
  return true;
end $$;
revoke all on function app.finish_amazon_payout_check(uuid, bigint, text) from public, anon, authenticated;
grant execute on function app.finish_amazon_payout_check(uuid, bigint, text) to service_role;

-- 出品中にAmazonの価格を変えた記録が入ったら、その商品だけ確認待ちに入れる。ここで失敗しても価格の記録は止めない。
create or replace function app.queue_amazon_payout_after_price_update()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  begin
    insert into app.amazon_payout_checks(item_id, reason, price) values (new.item_id, 'price_change', new.price);
  exception when others then
    raise warning 'queue_amazon_payout_after_price_update: %', sqlerrm;
  end;
  return null;
end $$;
revoke all on function app.queue_amazon_payout_after_price_update() from public, anon, authenticated;
create trigger amazon_price_updates_queue_payout after insert on app.amazon_price_updates
  for each row execute function app.queue_amazon_payout_after_price_update();

-- 手数料がまだ取れていない間の仮の振込見込み：今の振込想定金額と同じ手数料とみなして、売れた値段から引く（比率は使わない）。
create or replace function app.amazon_rough_payout(item app.items, p_price bigint)
returns bigint language sql stable set search_path to '' as $$
  select case when p_price > 0 and item.planned_payout > 0 and item.planned_price >= item.planned_payout
    then greatest(p_price - (item.planned_price - item.planned_payout), 0) end;
$$;

-- 取引中の商品の振込見込み（日別売上）。Amazonの注文は手数料APIの金額、ほかは今までと同じ。
create or replace function app.sale_notice_payout(item app.items, p_price bigint, p_source_key text, p_estimate bigint)
returns bigint language sql stable set search_path to '' as $$
  select case when p_source_key like '["amazon-%' then coalesce(p_estimate, app.amazon_rough_payout(item, p_price))
    else app.dashboard_notice_payout(item, p_price) end;
$$;
revoke all on function app.amazon_rough_payout(app.items, bigint) from public, anon, authenticated;
revoke all on function app.sale_notice_payout(app.items, bigint, text, bigint) from public, anon, authenticated;

-- 「売れました」の通知（Amazon用）：手数料APIの振込見込みで利益を出す。取れなかった時は「約…（概算）」と付ける。
create or replace function app.record_amazon_sale_notice(p_key text, p_item uuid, p_message text, p_price bigint, p_payout bigint)
returns boolean language plpgsql security definer set search_path to '' as $$
declare created boolean; message text := p_message; profit bigint; suffix text; exact boolean;
begin
  exact := p_payout is not null and p_payout between 0 and p_price;
  if p_item is not null and p_price between 1 and 999999999 then
    select case when exact then p_payout else app.amazon_rough_payout(i, p_price) end - coalesce(f.family_cost, i.cost_amount, 0)
      into profit
      from app.items i
      left join app.v_financial_members m on m.id = i.id
      left join app.v_financial_families f on f.family_key = m.family_key
     where i.id = p_item;
    if profit is not null then
      suffix := '｜' || case when exact then '' else '約' end || to_char(profit, 'FM999,999,990') || '円／'
        || to_char(round(profit * 100.0 / p_price, 1), 'FM99999990.0') || '%' || case when exact then '' else '（概算）' end;
      message := left(p_message, 250 - length(suffix)) || suffix;
    end if;
  end if;
  created := app.record_sale_notice(p_key, p_item, message);
  if p_price between 1 and 999999999 then
    update app.sale_notices set sale_price = p_price where source_key = p_key and sale_price is null;
  end if;
  return created;
end $$;
revoke all on function app.record_amazon_sale_notice(text, uuid, text, bigint, bigint) from public, anon, authenticated;

-- 注文の一覧のうち、まだ通知していない（＝これから手数料を取る）行だけを返す。同じ注文は何度も読むため。
create or replace function app.amazon_sale_lines_to_price(p_account text, p_rows jsonb)
returns setof text language sql stable security definer set search_path to '' as $$
  select x.line_id
    from jsonb_to_recordset(p_rows) as x(order_id text, line_id text, purchased_at timestamptz, amount bigint)
    join app.amazon_sale_poll p on p.account_id = p_account
   where x.amount > 0 and x.purchased_at >= p.enabled_at
     and not exists (select 1 from app.sale_notices n
       where n.source_key = jsonb_build_array(p_account, x.order_id, x.line_id)::text)
   limit 30;
$$;
revoke all on function app.amazon_sale_lines_to_price(text, jsonb) from public, anon, authenticated;
grant execute on function app.amazon_sale_lines_to_price(text, jsonb) to service_role;

create or replace function app.record_amazon_sale_page(p_account text, p_lease uuid, p_rows jsonb)
 returns integer
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  activation timestamptz;
  item app.items;
  r record;
  channel text;
  label text;
  queued integer:=0;
  item_price text;
  key text;
  check_id uuid;
begin
  select enabled_at into strict activation from app.amazon_sale_poll
  where account_id=p_account and lease_id=p_lease and lease_until>now() for update;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows)>200 then
    raise exception 'Invalid orders page';
  end if;
  -- payout：売れた値段でAmazonの手数料APIから出した振込見込み（Edge関数が付ける。取れなかった時は空）
  for r in select * from jsonb_to_recordset(p_rows) as x(order_id text,line_id text,sku text,asin text,product_title text,
     fulfillment text,purchased_at timestamptz,amount integer,payout bigint) loop
    if r.purchased_at is null or r.purchased_at < activation or r.purchased_at > now()
      or coalesce(r.order_id,'') !~ '^[0-9]{3}-[0-9]{7}-[0-9]{7}$' or length(coalesce(r.line_id,'')) not between 1 and 80
      or length(coalesce(r.sku,'')) not between 1 and 160 or coalesce(r.asin,'') !~ '^[A-Z0-9]{10}$'
      or coalesce(r.fulfillment,'') not in ('AMAZON','MERCHANT') then continue;end if;
    channel := (case r.fulfillment when 'AMAZON' then 'FBA' else '自己発送' end);
    label := (case p_account when 'amazon-1' then 'Amazon1' else 'Amazon2' end)||'（'||channel||'）';
    select i.* into item from app.items i
    where i.id=(select min(m.id::text)::uuid from app.items m where btrim(m.asin::text)=r.asin
      and (m.sales_channel::text=channel||right(p_account,1) or (p_account='amazon-1' and m.sales_channel::text=channel))
      and app.inventory_sku_matches(m.id,m.sku,r.sku) having count(*)=1);
    if item.id is not null then
      update app.items i set status='取引中',
        seller_trade_key=case when r.fulfillment='MERCHANT' then null else i.seller_trade_key end,
        seller_cancelled_at=case when r.fulfillment='MERCHANT' then null else i.seller_cancelled_at end,
        seller_cancelled_trade_key=case when r.fulfillment='MERCHANT' then null else i.seller_cancelled_trade_key end
      where i.id=item.id
        and (i.status='出品中'
          or (r.fulfillment='AMAZON' and i.status='商品登録前' and exists(
            select 1 from app.fba_inbound_items fi join app.fba_inbound_plans p on p.id=fi.plan_id
            where fi.item_id=i.id and p.stage<>'cancelled')))
        and i.sold_on is null and i.returned_on is null
        and not coalesce(i.malfunction_reported and i.malfunction_resolved_at is null,false)
        and (not i.is_accessory or app.is_standalone_accessory_serial(i.sku,i.lot_seq))
        and ((r.fulfillment='AMAZON' and i.sales_channel::text in ('FBA','FBA1','FBA2'))
          or (r.fulfillment='MERCHANT' and i.sales_channel::text in ('自己発送','自己発送1','自己発送2')))
        and r.purchased_at >= coalesce(
          case when r.fulfillment='AMAZON' then least(i.product_registered_at,
            (select min(p.created_at) from app.fba_inbound_items fi join app.fba_inbound_plans p on p.id=fi.plan_id
             where fi.item_id=i.id and p.stage<>'cancelled')) else i.product_registered_at end,
          i.purchased_at::timestamp at time zone 'Asia/Tokyo')
        and (i.purchased_at is null or (r.purchased_at at time zone 'Asia/Tokyo')::date >= i.purchased_at);
    end if;
    item_price := case when r.amount>0 then '｜'||to_char(r.amount,'FM999,999,990')||'円' end;
    key := jsonb_build_array(p_account,r.order_id,r.line_id)::text;
    if app.record_amazon_sale_notice(key,item.id,
      concat(label,'で売れました｜【',coalesce(app.product_serial(item.sku,item.lot_seq),left(r.sku,45)),'】',
        left(coalesce(item.title,r.product_title,''),100),item_price),
      case when r.amount>0 then r.amount::bigint end,r.payout) then
      queued:=queued+1;
      -- 取引中の振込想定金額も、売れた値段の手数料で入れ直す。取れていなければ待ちに残り、後で取り直す。
      -- ここで失敗しても、売れた通知と取引中への変更は止めない。
      begin
        insert into app.amazon_payout_checks(item_id,notice_id,reason,price)
          select i.id,n.id,'sale',r.amount from app.items i join app.sale_notices n on n.source_key=key
          where i.id=item.id and i.status='取引中' and r.amount>0
          returning id into check_id;
        if check_id is not null and r.payout is not null then
          perform app.finish_amazon_payout_check(check_id,r.payout);
        end if;
      exception when others then
        raise warning 'record_amazon_sale_page payout: %',sqlerrm;
      end;
    end if;
  end loop;
  return queued;
end $function$;

-- 日別売上：取引中のAmazonの商品は、手数料APIの振込見込みを使う（この1か所だけ変える）。
do $patch$
declare src text := pg_get_functiondef('app.read_dashboard_daily_sales_by_notice(date,date)'::regprocedure); before text;
begin
  before := src;
  src := replace(src, 'n.item_id, n.sale_price, (n.created_at', 'n.item_id, n.sale_price, n.source_key, n.payout_estimate, (n.created_at');
  if src = before then raise exception 'read_dashboard_daily_sales_by_notice：通知の列が見つかりません'; end if;
  before := src;
  src := replace(src, 'app.dashboard_notice_payout(i, n.sale_price)', 'app.sale_notice_payout(i, n.sale_price, n.source_key, n.payout_estimate)');
  if src = before then raise exception 'read_dashboard_daily_sales_by_notice：見込みの計算が見つかりません'; end if;
  execute src;
end $patch$;

notify pgrst, 'reload schema';
