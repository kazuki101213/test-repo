-- 2026-11-30 予備の受取評価の一覧が遅く（管理者で1.5秒、画面で6秒超）、ダッシュボードで読み込みエラーになった。
-- 在庫・受取評価の表の行ごとの権限確認（RLS）が原因なので、真偽だけを返す確認を定義者権限の関数にする。結果は同じ19件で0.04秒。
alter function app.purchase_receipt_evaluated(text, text) security definer;

create or replace function app.spare_purchase_has_inventory(p_market text, p_item_id text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select exists (
    select 1 from app.items i
     where i.marketplace_item_id = p_item_id
       and app.receipt_purchase_market(i.marketplace) = p_market
       and not app.receipt_item_is_spare_accessory(i))
$function$;
revoke all on function app.spare_purchase_has_inventory(text, text) from public, anon;
grant execute on function app.spare_purchase_has_inventory(text, text) to authenticated, service_role;

create or replace view app.v_spare_receipt_evaluation_tasks with (security_invoker = true) as
with spares as (
  select s.id, s.created_at, s.source_sku, s.title, s.model_no, s.asin, s.marketplace,
         btrim(s.marketplace_item_id) as marketplace_item_id,
         app.spare_receipt_market(s.marketplace) as market,
         coalesce(s.tracking_recorded_at + interval '3 days',
                  (s.purchased_at::timestamp at time zone 'Asia/Tokyo') + interval '10 days') as due_at
    from app.spare_accessories s
   where s.marketplace in ('メルカリ', 'ヤフオク', 'ヤフフリ', 'PayPayフリマ', 'ラクマ')
     and nullif(btrim(s.marketplace_item_id), '') is not null
), open_purchases as (
  select sp.*,
         row_number() over (partition by sp.market, sp.marketplace_item_id order by (sp.source_sku is null), sp.created_at, sp.id) as purchase_rank
    from spares sp
   where sp.due_at <= now()
     and not app.purchase_receipt_evaluated(sp.market, sp.marketplace_item_id)
     and not app.spare_purchase_has_inventory(sp.market, sp.marketplace_item_id)
)
select 'spare:' || o.id::text as id,
       o.id as spare_id,
       null::uuid as item_id,
       o.due_at as requested_at,
       coalesce(o.source_sku, '') as sku,
       substring(o.source_sku from '^([0-9]+)')::integer as lot_seq,
       o.title,
       o.model_no,
       o.asin,
       o.marketplace,
       o.marketplace_item_id,
       null::text as marketplace_url,
       true as is_accessory,
       'spare'::text as kind,
       app.spare_purchase_account_label(o.id) as purchase_account_label
  from open_purchases o
 where o.purchase_rank = 1;
revoke all on app.v_spare_receipt_evaluation_tasks from public, anon;
grant select on app.v_spare_receipt_evaluation_tasks to authenticated;
