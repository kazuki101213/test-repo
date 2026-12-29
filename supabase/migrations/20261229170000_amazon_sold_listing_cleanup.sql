-- 2026-12-29 ユーザー指示：「AmazonのAPIを使って、売れてから30日たった商品の出品を削除する」。
-- 売れて30日たった商品の、Amazonに残っている出品（SKU）を毎日自動で消す。
--
-- 消すのは Edge関数 amazon-sold-listing-cleanup。ここでは、スイッチ・対象の選び方・記録・毎日の予定を作る。
-- 最初はスイッチが切れている（enabled=false）。切れている間は、予定の時刻になっても何も呼ばない・消さない。
-- 消した出品は元に戻せないので、対象は次をすべて満たすものだけにする。
--   ・Amazon2（FBA2・自己発送2）で、販売済で、Amazonの売上と結び付いている（手で販売済にしただけのものは入れない）
--   ・売れた日から30日以上たっている。同じ通し番号の商品（返品の a など）も全部販売済で30日以上たっている
--   ・返品・返金があるときは、返品がアプリに登録済み（＝上の「同じ通し番号」で見張れる）
--   ・SKUが別の商品で使われていない
-- FBAの在庫が0か・購入できる状態でないか・ASINが同じかは、消す直前にEdge関数がAmazonで確かめる。
-- Amazon1は停止中でAPIが使えないため、対象に入れない。

create table if not exists app.amazon_listing_cleanup_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  wait_days integer not null default 30 check (wait_days >= 30),
  -- 1回に消す上限。選び方に誤りがあっても、一度に大量に消えないようにする
  max_deletes integer not null default 40 check (max_deletes between 1 and 100),
  last_run_at timestamptz,
  last_result jsonb,
  last_error text check (length(last_error) <= 500),
  updated_at timestamptz not null default now()
);
insert into app.amazon_listing_cleanup_settings(id) values (true) on conflict (id) do nothing;
alter table app.amazon_listing_cleanup_settings enable row level security;
revoke all on app.amazon_listing_cleanup_settings from public, anon, authenticated;
grant select on app.amazon_listing_cleanup_settings to service_role;

create table if not exists app.amazon_listing_cleanups (
  account_id text not null check (account_id = 'amazon-2'),
  sku text not null check (length(btrim(sku)) between 1 and 160),
  item_id uuid references app.items(id) on delete set null,
  asin text,
  sold_on date,
  -- requested=削除を送る直前・送った（Amazonで消えたかは次に確かめる） deleted=消えたのを確かめた absent=もともと無い skipped=条件に合わず消さなかった
  state text not null check (state in ('requested','deleted','absent','skipped')),
  reason text check (length(reason) <= 300),
  attempts integer not null default 0,
  requested_at timestamptz,
  checked_at timestamptz not null default now(),
  primary key (account_id, sku)
);
alter table app.amazon_listing_cleanups enable row level security;
revoke all on app.amazon_listing_cleanups from public, anon, authenticated;
grant select on app.amazon_listing_cleanups to service_role;

create or replace function app.amazon_listing_cleanup_candidates(p_limit integer default 100)
returns table(item_id uuid, sku text, asin text, sold_on date, fulfillment text)
language sql stable security definer set search_path = '' as $$
  with cutoff as (
    select (now() at time zone 'Asia/Tokyo')::date - s.wait_days as day from app.amazon_listing_cleanup_settings s
  ), sold as (
    select i.id, i.lot_seq, i.sku, btrim(i.asin::text) as asin, i.sold_on,
      case i.sales_channel::text when 'FBA2' then 'fba' else 'self' end as fulfillment
    from app.items i, cutoff c
    where i.status::text = '販売済' and i.sales_channel::text in ('FBA2','自己発送2') and i.sold_on <= c.day
      and btrim(i.asin::text) ~ '^[A-Z0-9]{10}$'
      and (not i.is_accessory or app.is_standalone_accessory_serial(i.sku, i.lot_seq))
      and exists (select 1 from app.amazon_sale_matches m where m.item_id = i.id)
      and not exists (
        select 1 from app.items o where o.lot_seq = i.lot_seq
          and (o.status::text <> '販売済' or o.sold_on is null or o.sold_on > c.day))
      -- 返金・返品が分かっているのに、戻った商品がまだアプリに無い
      and not (
        (coalesce(i.amazon_refund_amount, 0) <> 0 or i.returned_on is not null or i.amazon_returned_on is not null
          or exists (select 1 from app.amazon_fba_customer_returns r where r.source_item_id = i.id))
        and not exists (select 1 from app.amazon_fba_customer_returns r where r.source_item_id = i.id and r.item_id is not null))
      and not exists (select 1 from app.amazon_fba_customer_returns r where r.source_item_id = i.id and r.item_id is null)
  ), skus as (
    select s.id, s.sku from sold s where nullif(btrim(s.sku), '') is not null
    union
    select s.id, a.sku from sold s join app.item_sku_aliases a on a.item_id = s.id
    union
    select s.id, m.sku from sold s join app.amazon_sale_matches m on m.item_id = s.id where nullif(btrim(m.sku), '') is not null
  )
  select s.id, k.sku, s.asin, s.sold_on, s.fulfillment
  from skus k join sold s on s.id = k.id
  left join app.amazon_listing_cleanups d on d.account_id = 'amazon-2' and d.sku = k.sku
  where not exists (select 1 from app.items o where o.sku = k.sku and o.id <> s.id)
    and not exists (select 1 from app.item_sku_aliases a where a.sku = k.sku and a.item_id <> s.id)
    and not exists (select 1 from app.amazon_sale_matches m where m.sku = k.sku and m.item_id <> s.id)
    and not exists (
      select 1 from app.amazon_fba_customer_returns r where r.source_sku = k.sku and r.item_id is null)
    and (d.sku is null or d.state = 'requested' or (d.state = 'skipped' and d.checked_at < now() - interval '20 hours'))
  order by (d.sku is not null), s.sold_on, k.sku
  limit greatest(1, least(coalesce(p_limit, 100), 200));
$$;
revoke all on function app.amazon_listing_cleanup_candidates(integer) from public, anon, authenticated;
grant execute on function app.amazon_listing_cleanup_candidates(integer) to service_role;

-- 結果を1件ずつ残す。requested は「消してよいか」の最後の確かめを兼ねる：
-- スイッチが入っていて、今も対象に入っているときだけ true（true のときだけEdge関数が削除を送る）。
create or replace function app.record_amazon_listing_cleanup(p_item_id uuid, p_sku text, p_state text, p_reason text default null)
returns boolean language plpgsql security definer set search_path = '' as $function$
declare c record;
begin
  if p_state is null or p_state not in ('requested','deleted','absent','skipped') then raise exception '記録の種類が不正です'; end if;
  if not exists (select 1 from app.amazon_listing_cleanup_settings where enabled) then return false; end if;
  select * into c from app.amazon_listing_cleanup_candidates(200) x where x.item_id = p_item_id and x.sku = p_sku;
  if not found then return false; end if;
  insert into app.amazon_listing_cleanups as t(account_id, sku, item_id, asin, sold_on, state, reason, attempts, requested_at)
  values ('amazon-2', p_sku, c.item_id, c.asin, c.sold_on, p_state, left(p_reason, 300),
    case when p_state = 'requested' then 1 else 0 end, case when p_state = 'requested' then now() end)
  on conflict (account_id, sku) do update set item_id = excluded.item_id, asin = excluded.asin, sold_on = excluded.sold_on,
    -- 前に削除を送ったものが無くなっていれば、もともと無いのではなく「消えた」
    state = case when excluded.state = 'absent' and t.requested_at is not null then 'deleted' else excluded.state end, reason = excluded.reason, attempts = t.attempts + excluded.attempts,
    requested_at = coalesce(excluded.requested_at, t.requested_at), checked_at = now();
  return true;
end $function$;
revoke all on function app.record_amazon_listing_cleanup(uuid, text, text, text) from public, anon, authenticated;
grant execute on function app.record_amazon_listing_cleanup(uuid, text, text, text) to service_role;

-- 1回分の終わり。失敗したときは、ほかの定期処理と同じ通知を1日1回だけ出す。
create or replace function app.finish_amazon_listing_cleanup(p_result jsonb, p_error text default null)
returns void language plpgsql security definer set search_path = '' as $function$
begin
  update app.amazon_listing_cleanup_settings
  set last_run_at = now(), last_result = p_result, last_error = left(p_error, 500), updated_at = now();
  if nullif(btrim(p_error), '') is not null then
    perform app.record_sale_notice(
      jsonb_build_array('job-health', 'amazon-sold-listing-cleanup', (now() at time zone 'Asia/Tokyo')::date)::text, null::uuid,
      left('売れて30日たったAmazonの出品の削除が、途中で止まりました｜' || p_error, 250));
  end if;
end $function$;
revoke all on function app.finish_amazon_listing_cleanup(jsonb, text) from public, anon, authenticated;
grant execute on function app.finish_amazon_listing_cleanup(jsonb, text) to service_role;

-- 毎日 5:40（日本時間）。スイッチが入っていて、対象があるときだけ呼ぶ。
select cron.schedule('amazon-sold-listing-cleanup', '40 20 * * *', $cron$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'delivery_push_project_url') || '/functions/v1/amazon-sold-listing-cleanup',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-amazon-cron-token', (select decrypted_secret from vault.decrypted_secrets where name = 'amazon_daily_sync_token')),
    body := '{"dryRun":false}'::jsonb, timeout_milliseconds := 150000)
  where exists (select 1 from app.amazon_listing_cleanup_settings where enabled)
    and exists (select 1 from app.amazon_listing_cleanup_candidates(1));
$cron$);
