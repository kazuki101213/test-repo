-- 2026-12-04 ユーザー指示：「通知が来るだけじゃ確認できない。どこで確認したらいい？」
--   受取評価の遅れの報告を、管理アプリの「やること」に一覧で出す。
-- ・候補に商品ページのURLを加える。
-- ・app.receipt_overdue_report_items()：最新の報告の「遅れ」「注意」のうち、今もまだ評価の記録がないものを返す（管理者だけ）。

create or replace function app.receipt_overdue_candidates()
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  with purchases as (
    select app.receipt_purchase_market(i.marketplace) as site, i.marketplace_item_id as item_id,
           min(i.purchased_at) as purchased_at,
           array_agg(distinct i.status::text order by i.status::text) as statuses,
           string_agg(distinct i.lot_seq::text, '・') as lots,
           max(i.marketplace_url) as url,
           bool_or(i.inspected_at is not null) as inspected,
           bool_or(exists (select 1 from app.receipt_evaluation_tasks t where t.item_id = i.id and t.completed_at is null)) as open_task
      from app.items i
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
           'statuses', to_jsonb(n.statuses), 'inspected', n.inspected, 'open_task', n.open_task) order by n.no), '[]'::jsonb)
    from numbered n;
$$;
revoke all on function app.receipt_overdue_candidates() from public, anon, authenticated;
grant execute on function app.receipt_overdue_candidates() to service_role;

create or replace function app.receipt_overdue_report_items()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare result jsonb;
begin
  if auth.uid() is null or not app.is_admin() then
    raise exception '管理者だけが見られます' using errcode = '42501';
  end if;
  with report as (
    select r.report_date, r.candidates, r.judgments from app.receipt_overdue_reports r order by r.report_date desc limit 1
  ), cands as (
    select report.report_date, c from report, jsonb_array_elements(report.candidates) c
  ), judged as (
    select j from report, jsonb_array_elements(report.judgments) j
  ), rows as (
    select cands.report_date, cands.c, judged.j,
           coalesce(nullif(cands.c->>'url', ''),
                    (select max(i.marketplace_url) from app.items i
                      where i.marketplace_item_id = cands.c->>'item_id'
                        and app.receipt_purchase_market(i.marketplace) = cands.c->>'site')) as url
      from cands join judged on (cands.c->>'no') = (judged.j->>'no')
     where judged.j->>'level' in ('遅れ', '注意')
       and not app.purchase_receipt_evaluated(cands.c->>'site', cands.c->>'item_id')
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'report_date', report_date, 'level', j->>'level', 'reason', j->>'reason',
           'site', c->>'site', 'item_id', c->>'item_id', 'lots', c->>'lots', 'days', (c->>'days')::int, 'url', url)
           order by case j->>'level' when '遅れ' then 0 else 1 end, (c->>'days')::int desc, c->>'lots'), '[]'::jsonb)
    into result from rows;
  return result;
end
$$;
revoke all on function app.receipt_overdue_report_items() from public, anon;
grant execute on function app.receipt_overdue_report_items() to authenticated;

notify pgrst, 'reload schema';
