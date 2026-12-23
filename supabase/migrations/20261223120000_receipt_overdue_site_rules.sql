-- 2026-12-23 ユーザー指示：受取評価の毎朝の通知を、サイトごとの期限（メルカリは到着から2日・発送から9日など）に
-- 引っかかる危険なものだけにし、SKU・商品ID・型番を出す。危険なものが無い日は通知しない（報告は残す）。

alter table app.receipt_overdue_reports drop constraint receipt_overdue_reports_source_check;
alter table app.receipt_overdue_reports add constraint receipt_overdue_reports_source_check
  check (source = any (array['gemini'::text, 'rule'::text, 'site-rule'::text]));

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
           max(i.marketplace_url) as url,
           bool_or(i.inspected_at is not null) as inspected,
           bool_or(exists (select 1 from app.receipt_evaluation_tasks t where t.item_id = i.id and t.completed_at is null)) as open_task
      from app.items i
      left join app.products p on p.id = i.product_id
     where i.marketplace::text in ('メルカリ', 'ヤフオク', 'ヤフフリ', 'PayPayフリマ', 'ラクマ')
       and i.purchased_at >= (now() at time zone 'Asia/Tokyo')::date - 60
       and i.purchased_at <= (now() at time zone 'Asia/Tokyo')::date
       and i.marketplace_item_id is not null
       and i.status::text not in ('受取前', '返品処理')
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
           'statuses', to_jsonb(n.statuses), 'inspected', n.inspected, 'open_task', n.open_task) order by n.no), '[]'::jsonb)
    from numbered n;
$function$;

-- 危険なものが無い日（p_message が空）は、報告だけ残してプッシュ通知を送らない。
create or replace function app.save_receipt_overdue_report(p_date date, p_candidates jsonb, p_judgments jsonb, p_message text, p_source text)
 returns boolean
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare saved integer; quiet boolean := nullif(btrim(coalesce(p_message, '')), '') is null;
begin
  insert into app.receipt_overdue_reports(report_date, candidates, judgments, message, source)
  values (p_date, p_candidates, p_judgments, case when quiet then '期限に引っかかるものはありません（通知なし）' else p_message end, p_source)
  on conflict (report_date) do nothing;
  get diagnostics saved = row_count;
  if saved = 0 then
    return false;
  end if;
  if not quiet then
    perform app.record_sale_notice(jsonb_build_array('receipt-overdue-report', p_date::text)::text, null, p_message);
  end if;
  return true;
end
$function$;
