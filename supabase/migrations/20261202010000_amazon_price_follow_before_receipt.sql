-- 2026-12-02 ユーザー指定：Amazonが受け取る前の出品（FBAで出品登録済み・まだ倉庫で受領されていない在庫）は、
-- 在庫の販売予定金額（商品リストの価格に連動）にAmazonの出品価格を合わせる。受領後・出品中の商品はそのまま。

-- 最後にAmazonで確かめた価格（同じ値なら次は読まない）
create table if not exists app.amazon_price_follow (
  item_id uuid primary key references app.items(id) on delete cascade,
  sku text not null,
  account_id text not null,
  price bigint,
  checked_at timestamptz not null default now(),
  last_error text,
  retry_at timestamptz
);
-- 書き換えた履歴
create table if not exists app.amazon_price_follow_log (
  id bigint generated always as identity primary key,
  item_id uuid not null references app.items(id) on delete cascade,
  sku text not null,
  account_id text not null,
  before_price bigint,
  after_price bigint not null,
  verified boolean not null default false,
  created_at timestamptz not null default now()
);
alter table app.amazon_price_follow enable row level security;
alter table app.amazon_price_follow_log enable row level security;
revoke all on app.amazon_price_follow, app.amazon_price_follow_log from public, anon, authenticated;
grant select, insert, update, delete on app.amazon_price_follow to service_role;
grant select, insert on app.amazon_price_follow_log to service_role;
grant usage on sequence app.amazon_price_follow_log_id_seq to service_role;
create policy amazon_price_follow_log_admin_read on app.amazon_price_follow_log for select to authenticated using (app.is_admin());
grant select on app.amazon_price_follow_log to authenticated;

-- 対象：状態が受取前・検品中・商品登録前、最新のFBA出品登録が受付済み、
-- どの納品プラン（取り消し以外）でもAmazonの受領数が1以上になっていない、
-- 販売予定金額が前回Amazonで確かめた価格と違う（または未確認）。
create or replace function app.amazon_price_follow_due(p_limit integer)
returns table(item_id uuid, sku text, account_id text, asin text, planned_price bigint, known_price bigint)
language sql stable security definer
set search_path to 'pg_catalog', 'app'
as $$
  with latest as (
    select distinct on (s.item_id) s.item_id, s.sku, s.account_id, s.asin, s.sales_channel, s.state
      from app.amazon_listing_submissions s
     order by s.item_id, s.created_at desc
  )
  select i.id, l.sku, l.account_id, l.asin, i.planned_price, f.price
    from app.items i
    join latest l on l.item_id = i.id
    left join app.amazon_price_follow f on f.item_id = i.id
   where i.status in ('受取前', '検品中', '商品登録前')
     and l.state in ('accepted', 'verified')
     and l.sales_channel::text like 'FBA%'
     and i.planned_price > 0
     and not exists (
       select 1
         from app.fba_inbound_items fi
         join app.fba_inbound_plans p on p.id = fi.plan_id
         cross join lateral jsonb_array_elements(case when jsonb_typeof(p.work->'shipments') = 'array' then p.work->'shipments' else '[]'::jsonb end) sh
        where fi.item_id = i.id and p.stage <> 'cancelled'
          and sh->>'status' in ('DELIVERED', 'CHECKED_IN', 'RECEIVING', 'CLOSED')
          and jsonb_typeof(sh->'received'->fi.sku) = 'number'
          and (sh->'received'->>fi.sku)::numeric >= 1
     )
     and (f.item_id is null or f.price is distinct from i.planned_price or f.sku <> l.sku)
     and (f.retry_at is null or f.retry_at < now())
   order by f.checked_at nulls first, i.sku
   limit greatest(1, least(coalesce(p_limit, 10), 30));
$$;
revoke all on function app.amazon_price_follow_due(integer) from public, anon, authenticated;
grant execute on function app.amazon_price_follow_due(integer) to service_role;

-- 10分ごと（対象が無ければAmazonには何も聞かない）
select cron.schedule('amazon-price-follow', '3-59/10 * * * *', $cmd$
  with config as (
    select (select decrypted_secret from vault.decrypted_secrets where name='delivery_push_project_url') project_url,
           (select decrypted_secret from vault.decrypted_secrets where name='amazon_daily_sync_token') token
  )
  select net.http_post(
    url := rtrim(project_url,'/') || '/functions/v1/amazon-price-follow',
    headers := jsonb_build_object('Content-Type','application/json','x-amazon-cron-token',token),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  ) from config
  where exists (select 1 from app.amazon_price_follow_due(1));
$cmd$);

notify pgrst, 'reload schema';
