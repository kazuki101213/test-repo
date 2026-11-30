-- 「受取評価（予備）」は、動作不良からヤフオク販売に回した本体のリモコン（予備に移したもの）だけに出す（2026-11-30 ユーザー指摘）。
-- ユーザーの指示は「動作不良でヤフオク販売にしたとき、動作◯のリモコンは受取評価をする」だけで、
-- 予備の購入すべてに出す（PR #866）は指示の取り違えだった。予備のリストにない（別の本体に使った）ものまで出ていた。
-- 対象：予備の元の番号（source_sku）の本体が workflow_decision = 'yahoo'（動作不良 → ヤフオク販売）のもの。
-- 出す時期・1回だけ・完了の仕方は今までどおり。対象外になった分の完了記録などのデータは消さない。

create or replace function app.spare_from_yahoo_malfunction_body(p_source_sku text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select p_source_sku is not null and exists (
    select 1 from app.items b
     where b.lot_seq = substring(p_source_sku from '^([0-9]+)')::integer
       and not b.is_accessory
       and app.product_serial(b.sku, b.lot_seq) = upper(substring(p_source_sku from '^([0-9]+[a-zA-Z]*)'))
       and b.workflow_decision = 'yahoo')
$function$;
revoke all on function app.spare_from_yahoo_malfunction_body(text) from public, anon;
grant execute on function app.spare_from_yahoo_malfunction_body(text) to authenticated, service_role;

create or replace view app.v_spare_receipt_evaluation_tasks
with (security_invoker = true)
as
 WITH spares AS (
         SELECT s.id,
            s.created_at,
            s.source_sku,
            s.title,
            s.model_no,
            s.asin,
            s.marketplace,
            btrim(s.marketplace_item_id) AS marketplace_item_id,
            app.spare_receipt_market(s.marketplace) AS market,
                CASE
                    WHEN app.spare_arrived_with_body(s.source_sku, s.created_at) THEN s.created_at
                    ELSE COALESCE(s.tracking_recorded_at + '3 days'::interval, (s.purchased_at::timestamp without time zone AT TIME ZONE 'Asia/Tokyo'::text) + '10 days'::interval)
                END AS due_at
           FROM app.spare_accessories s
          WHERE (s.marketplace = ANY (ARRAY['メルカリ'::text, 'ヤフオク'::text, 'ヤフフリ'::text, 'PayPayフリマ'::text, 'ラクマ'::text])) AND NULLIF(btrim(s.marketplace_item_id), ''::text) IS NOT NULL
            AND app.spare_from_yahoo_malfunction_body(s.source_sku)
        ), open_purchases AS (
         SELECT sp.id,
            sp.created_at,
            sp.source_sku,
            sp.title,
            sp.model_no,
            sp.asin,
            sp.marketplace,
            sp.marketplace_item_id,
            sp.market,
            sp.due_at,
            row_number() OVER (PARTITION BY sp.market, sp.marketplace_item_id ORDER BY (sp.source_sku IS NULL), sp.created_at, sp.id) AS purchase_rank
           FROM spares sp
          WHERE sp.due_at <= now() AND NOT app.purchase_receipt_evaluated(sp.market, sp.marketplace_item_id) AND NOT app.spare_purchase_has_inventory(sp.market, sp.marketplace_item_id)
        )
 SELECT 'spare:'::text || id::text AS id,
    id AS spare_id,
    NULL::uuid AS item_id,
    due_at AS requested_at,
    COALESCE(source_sku, ''::text) AS sku,
    "substring"(source_sku, '^([0-9]+)'::text)::integer AS lot_seq,
    title,
    model_no,
    asin,
    marketplace,
    marketplace_item_id,
    NULL::text AS marketplace_url,
    true AS is_accessory,
    'spare'::text AS kind,
    app.spare_purchase_account_label(id) AS purchase_account_label
   FROM open_purchases o
  WHERE purchase_rank = 1;
