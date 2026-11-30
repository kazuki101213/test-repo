-- 動作確認がまだの商品に、出品・FBA納品のやることを同時に出さない（2026-11-30 ユーザー指摘）。
-- 例：2502（検品中・動作確認前）に「動作確認お願いします。」と「FBA納品お願いします。」が並んでいた。
-- 出品・納品の期限は追跡番号の登録から数えるため、動作確認が遅れると期限が先に来て2つ並んでいた。
-- 動作確認（または動作不良の報告）が済むまでは動作確認だけを出し、済んだら出品・納品を出す。
-- 出品・納品の「(N日経過)」は今までどおり追跡番号の登録から数える。納品アプリ・管理アプリの両方に適用。
-- 同じ考え方で、納品アプリでは、ほかのやること（返信の確認・写真の修正など、notices のどれか）が残っている間も
-- 出品・納品を出さない（前は写真承認済みのときだけ）。例：2525・2527・2547 で「動作不良への返信（ヤフオク販売お願いします）」と
-- 「ヤフオク出品お願いします」が並んでいた。返信を確認したら出品・納品が出る。
-- 原則：1つの商品には、今やるべきやることを1つだけ出す。

create or replace view app.v_delivery_work_tasks
with (security_invoker = true, security_barrier = true)
as
 WITH notices AS MATERIALIZED (
         SELECT n.id,
            n.item_id,
            n.kind,
            n.created_at,
            n.sku,
            n.lot_seq,
            n.marketplace_item_id,
            n.marketplace,
            n.marketplace_url,
            n.expires_at,
            n.reason,
            t.recorded_at AS tracking_recorded_at,
            app.delivery_listing_request_title(i.sales_channel) AS listing_request_title
           FROM app.v_delivery_notice_tasks n
             LEFT JOIN app.items i ON i.id = n.item_id AND n.kind = 'photo_approved'::text
             LEFT JOIN app.item_tracking_recordings t ON t.item_id = n.item_id
          WHERE n.kind <> 'photo_approved'::text OR NOT workload_private.delivery_fba_confirmed(n.item_id)
        ), candidates AS (
         SELECT i.id,
            i.sku,
            i.lot_seq,
            i.marketplace_item_id,
            i.marketplace,
            i.marketplace_url,
            i.created_at,
            t.recorded_at,
            i.status,
            i.inspected_at,
            i.malfunction_reported_at,
            i.listed_on,
            app.sales_channel_family(i.sales_channel) AS channel
           FROM app.items i
             LEFT JOIN app.item_tracking_recordings t ON t.item_id = i.id
          WHERE (( SELECT auth.uid() AS uid)) IS NOT NULL AND (EXISTS ( SELECT 1
                   FROM app.staff s
                  WHERE s.id = (( SELECT app.current_staff_id() AS current_staff_id)) AND s.is_active)) AND (( SELECT app.is_admin() AS is_admin) OR i.deliverer_id = (( SELECT app.current_staff_id() AS current_staff_id))) AND i.deliverer_id IS NOT NULL AND (NOT i.is_accessory OR app.is_standalone_accessory_serial(i.sku, i.lot_seq)) AND (i.status = ANY (ARRAY['受取前'::app.item_status, '検品中'::app.item_status, '商品登録前'::app.item_status])) AND i.sold_on IS NULL AND NULLIF(btrim(i.tracking_no), ''::text) IS NOT NULL
        )
 SELECT notices.id,
    notices.item_id,
    notices.kind,
    notices.created_at,
    notices.sku,
    notices.lot_seq,
    notices.marketplace_item_id,
    notices.marketplace,
    notices.marketplace_url,
    notices.expires_at,
    notices.reason,
    notices.tracking_recorded_at,
    notices.listing_request_title
   FROM notices
UNION ALL
 SELECT 'inspection:'::text || i.id::text AS id,
    i.id AS item_id,
    'inspection'::text AS kind,
    COALESCE(i.recorded_at, i.created_at) AS created_at,
    i.sku,
    i.lot_seq,
    i.marketplace_item_id,
    i.marketplace,
    i.marketplace_url,
    NULL::timestamp with time zone AS expires_at,
    NULL::text AS reason,
    i.recorded_at AS tracking_recorded_at,
    NULL::text AS listing_request_title
   FROM candidates i
  WHERE (i.status = ANY (ARRAY['受取前'::app.item_status, '検品中'::app.item_status])) AND i.inspected_at IS NULL AND i.malfunction_reported_at IS NULL
UNION ALL
 SELECT 'listing_due:'::text || i.id::text AS id,
    i.id AS item_id,
    'listing_due'::text AS kind,
    i.recorded_at AS created_at,
    i.sku,
    i.lot_seq,
    i.marketplace_item_id,
    i.marketplace,
    i.marketplace_url,
    NULL::timestamp with time zone AS expires_at,
    NULL::text AS reason,
    i.recorded_at AS tracking_recorded_at,
    app.delivery_listing_request_title(i.channel) AS listing_request_title
   FROM candidates i
  WHERE i.recorded_at IS NOT NULL AND i.listed_on IS NULL AND (i.channel = ANY (ARRAY['FBA'::app.sales_channel, '自己発送'::app.sales_channel, 'メルカリ'::app.sales_channel, 'ヤフオク'::app.sales_channel, 'ヤフフリ'::app.sales_channel])) AND NOT (EXISTS ( SELECT 1
           FROM notices n
          WHERE n.item_id = i.id)) AND (i.channel <> 'FBA'::app.sales_channel OR NOT workload_private.delivery_fba_confirmed(i.id))
    -- 動作確認のやることが出ている間は出さない（上の inspection と同じ条件の否定）。ほかのやることがある間も出さない（上の NOT EXISTS）
    AND NOT ((i.status = ANY (ARRAY['受取前'::app.item_status, '検品中'::app.item_status])) AND i.inspected_at IS NULL AND i.malfunction_reported_at IS NULL);

create or replace view app.v_admin_work_deadlines
with (security_invoker = true, security_barrier = true)
as
 WITH candidates AS (
         SELECT i.id,
            i.sku,
            i.lot_seq,
            i.sales_channel,
            i.marketplace,
            i.marketplace_item_id,
            i.marketplace_url,
            t.recorded_at,
            i.status,
            GREATEST(i.inspected_at, i.malfunction_reported_at) AS action_at,
            i.listed_on,
            app.sales_channel_family(i.sales_channel) AS channel,
            i.is_accessory AND NOT app.is_standalone_accessory_serial(i.sku, i.lot_seq) AS linked_accessory,
            parent.id AS parent_id,
            GREATEST(parent.inspected_at, parent.malfunction_reported_at) AS parent_action_at,
            parent.packed_on AS parent_work_completed_on
           FROM app.items i
             JOIN app.item_tracking_recordings t ON t.item_id = i.id
             LEFT JOIN app.items parent ON parent.id = i.parent_item_id AND NOT parent.is_accessory
          WHERE (( SELECT auth.uid() AS uid)) IS NOT NULL AND ( SELECT app.is_admin() AS is_admin) AND (EXISTS ( SELECT 1
                   FROM app.staff s
                  WHERE s.id = (( SELECT app.current_staff_id() AS current_staff_id)) AND s.is_active)) AND i.deliverer_id IS NOT NULL AND i.sold_on IS NULL AND (i.status = ANY (ARRAY['受取前'::app.item_status, '検品中'::app.item_status, '商品登録前'::app.item_status])) AND NULLIF(btrim(i.tracking_no), ''::text) IS NOT NULL
        )
 SELECT i.id,
    i.id AS item_id,
    i.sku,
    i.lot_seq,
    i.sales_channel,
    i.marketplace,
    i.marketplace_item_id,
    i.marketplace_url,
    i.recorded_at AS created_at,
    'listing'::text AS kind,
    i.id AS action_item_id
   FROM candidates i
  WHERE NOT i.linked_accessory AND i.recorded_at <= (now() - '7 days'::interval) AND i.listed_on IS NULL AND (i.channel = ANY (ARRAY['メルカリ'::app.sales_channel, 'ヤフオク'::app.sales_channel, '自己発送'::app.sales_channel, 'FBA'::app.sales_channel, 'ヤフフリ'::app.sales_channel])) AND (i.channel <> 'FBA'::app.sales_channel OR NOT workload_private.delivery_fba_confirmed(i.id))
    -- 動作確認（または動作不良の報告）がまだの間は、出品・納品の期限を出さない
    AND NOT ((i.status = ANY (ARRAY['受取前'::app.item_status, '検品中'::app.item_status])) AND i.action_at IS NULL)
UNION ALL
 SELECT i.id,
    i.id AS item_id,
    i.sku,
    i.lot_seq,
    i.sales_channel,
    i.marketplace,
    i.marketplace_item_id,
    i.marketplace_url,
    i.recorded_at AS created_at,
    'inspection'::text AS kind,
        CASE
            WHEN i.linked_accessory THEN COALESCE(i.parent_id, i.id)
            ELSE i.id
        END AS action_item_id
   FROM candidates i
  WHERE i.recorded_at <= (now() - '3 days'::interval) AND i.action_at IS NULL AND ((i.status = ANY (ARRAY['受取前'::app.item_status, '検品中'::app.item_status])) OR i.linked_accessory) AND NOT (i.linked_accessory AND COALESCE(i.parent_action_at >= i.recorded_at, false)) AND NOT (i.linked_accessory AND i.status = '商品登録前'::app.item_status AND COALESCE(i.parent_work_completed_on > (i.recorded_at AT TIME ZONE 'Asia/Tokyo'::text)::date, false))
UNION ALL
 SELECT t.id,
    i.id AS item_id,
    i.sku,
    i.lot_seq,
    i.sales_channel,
    i.marketplace,
    i.marketplace_item_id,
    i.marketplace_url,
    t.created_at,
    'shipping'::text AS kind,
    i.id AS action_item_id
   FROM app.delivery_shipping_tasks t
     JOIN app.items i ON i.id = t.item_id
  WHERE (( SELECT auth.uid() AS uid)) IS NOT NULL AND ( SELECT app.is_admin() AS is_admin) AND (EXISTS ( SELECT 1
           FROM app.staff s
          WHERE s.id = (( SELECT app.current_staff_id() AS current_staff_id)) AND s.is_active)) AND t.resolved_at IS NULL AND t.created_at <= (now() - '24:00:00'::interval) AND (i.status = ANY (ARRAY['取引中'::app.item_status, '販売済'::app.item_status])) AND i.shipped_on IS NULL AND NOT app.current_trade_completed(i.id) AND (app.sales_channel_family(i.sales_channel) = ANY (ARRAY['メルカリ'::app.sales_channel, 'ヤフオク'::app.sales_channel, '自己発送'::app.sales_channel]));
