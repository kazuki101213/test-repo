-- 2026-12-24 ユーザー指示：「配達はだいたい1〜2日で終わるから、追跡番号が反映されてから2日後に到着した、という考え方も追加して」。
-- メルカリの到着日は、納品アプリで受け取った日と「追跡番号が入った日＋2日」の早いほうを使う（判定は receipt-overdue-report/logic.ts）。
-- まだ受け取っていない（受取前）メルカリの品も、追跡番号が入っていれば対象にする。
create or replace function app.receipt_overdue_candidates()
 returns jsonb
 language sql
 stable security definer
 set search_path to ''
as $function$
  with purchases as (
    select app.receipt_purchase_market(i.marketplace) as site, i.marketplace_item_id as item_id,
           min(i.purchased_at) as purchased_at,
           array_agg(distinct i.status::text order by i.status::text) as statuses,
           string_agg(distinct i.lot_seq::text, '・') as lots,
           string_agg(distinct i.sku, '・') as skus,
           string_agg(distinct nullif(btrim(p.model_no), ''), '・') as models,
           min((i.received_at at time zone 'Asia/Tokyo')::date) as received_on,
           min((t.recorded_at at time zone 'Asia/Tokyo')::date) as tracking_on,
           max(i.marketplace_url) as url,
           bool_or(i.inspected_at is not null) as inspected,
           bool_or(exists (select 1 from app.receipt_evaluation_tasks t where t.item_id = i.id and t.completed_at is null)) as open_task
      from app.items i
      left join app.products p on p.id = i.product_id
      left join app.item_tracking_recordings t on t.item_id = i.id
     where i.marketplace::text in ('メルカリ', 'ヤフオク', 'ヤフフリ', 'PayPayフリマ', 'ラクマ')
       and i.purchased_at >= (now() at time zone 'Asia/Tokyo')::date - 60
       and i.purchased_at <= (now() at time zone 'Asia/Tokyo')::date
       and i.marketplace_item_id is not null
       and i.status::text <> '返品処理'
       -- まだ受け取っていない品は、メルカリで追跡番号が入っているものだけ（追跡番号から2日で届いたとみなす）
       and (i.status::text <> '受取前' or (i.marketplace::text = 'メルカリ' and t.recorded_at is not null))
     group by 1, 2
  ), pending as (
    select p.* from purchases p
     where not app.purchase_receipt_evaluated(p.site, p.item_id)
       and not exists (select 1 from workload_private.yahoo_auction_seller_types s
                        where p.site = 'ヤフオク' and s.auction_id = lower(p.item_id) and s.is_store)
  ), numbered as (
    select row_number() over (order by p.purchased_at, p.site, p.item_id) as no, p.*,
           (now() at time zone 'Asia/Tokyo')::date - p.purchased_at as days
      from pending p
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'no', n.no, 'site', n.site, 'item_id', n.item_id, 'lots', n.lots, 'days', n.days, 'url', n.url,
           'skus', n.skus, 'models', n.models, 'purchased_on', n.purchased_at, 'received_on', n.received_on,
           'tracking_on', n.tracking_on,
           'statuses', to_jsonb(n.statuses), 'inspected', n.inspected, 'open_task', n.open_task) order by n.no), '[]'::jsonb)
    from numbered n;
$function$;
