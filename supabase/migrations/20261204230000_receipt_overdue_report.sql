-- 2026-12-04 ユーザー指示：仕入れの受取評価が遅れると、メルカリ・ヤフオクのアカウントが傷つく。
--   遅れているものをGeminiで判断し、毎日報告する。
-- ・候補：メルカリ・ヤフオク・Yahoo!フリマ・ラクマで60日以内に買った商品のうち、受取評価の記録がないもの
--   （app.purchase_receipt_evaluated が偽のもの。受取前・返品処理・ヤフオクのストア購入・購入日が空欄や未来のものは除く）。
--   同じ購入（サイト＋商品ID）は1件にまとめる。
-- ・毎朝9時に Edge関数 receipt-overdue-report が Gemini で「遅れ・注意・問題なし」を判断し、
--   報告を app.receipt_overdue_reports に残して、管理アプリのプッシュ通知（record_sale_notice）で送る。1日1回。

create table if not exists app.receipt_overdue_reports (
  report_date date primary key,
  created_at timestamptz not null default now(),
  candidates jsonb not null,
  judgments jsonb not null,
  message text not null check (length(message) between 1 and 250),
  source text not null check (source in ('gemini', 'rule'))
);
alter table app.receipt_overdue_reports enable row level security;
revoke all on app.receipt_overdue_reports from public, anon, authenticated;
grant select on app.receipt_overdue_reports to authenticated;
drop policy if exists receipt_overdue_reports_admin_read on app.receipt_overdue_reports;
create policy receipt_overdue_reports_admin_read on app.receipt_overdue_reports
  for select to authenticated using ((select app.is_admin()));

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
     -- 評価済みかは既存の判定（拡張機能の評価成功・完了／サイト確認済みのやること・予備の完了）と同じ。
     where not app.purchase_receipt_evaluated(p.site, p.item_id)
       and not exists (select 1 from workload_private.yahoo_auction_seller_types s
                        where p.site = 'ヤフオク' and s.auction_id = lower(p.item_id) and s.is_store)
  ), numbered as (
    select row_number() over (order by p.purchased_at, p.site, p.item_id) as no, p.*,
           (now() at time zone 'Asia/Tokyo')::date - p.purchased_at as days
      from pending p
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'no', n.no, 'site', n.site, 'item_id', n.item_id, 'lots', n.lots, 'days', n.days,
           'statuses', to_jsonb(n.statuses), 'inspected', n.inspected, 'open_task', n.open_task) order by n.no), '[]'::jsonb)
    from numbered n;
$$;
revoke all on function app.receipt_overdue_candidates() from public, anon, authenticated;
grant execute on function app.receipt_overdue_candidates() to service_role;

create or replace function app.save_receipt_overdue_report(
  p_date date, p_candidates jsonb, p_judgments jsonb, p_message text, p_source text
) returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare saved integer;
begin
  insert into app.receipt_overdue_reports(report_date, candidates, judgments, message, source)
  values (p_date, p_candidates, p_judgments, p_message, p_source)
  on conflict (report_date) do nothing;
  get diagnostics saved = row_count;
  if saved = 0 then
    return false;
  end if;
  perform app.record_sale_notice(jsonb_build_array('receipt-overdue-report', p_date::text)::text, null, p_message);
  return true;
end
$$;
revoke all on function app.save_receipt_overdue_report(date, jsonb, jsonb, text, text) from public, anon, authenticated;
grant execute on function app.save_receipt_overdue_report(date, jsonb, jsonb, text, text) to service_role;

-- 毎朝9時（日本時間）＝ 0時（UTC）
select cron.unschedule(jobid) from cron.job where jobname = 'receipt-overdue-report';
select cron.schedule('receipt-overdue-report', '0 0 * * *', $cmd$
  with config as (
    select (select decrypted_secret from vault.decrypted_secrets where name='delivery_push_project_url') project_url,
           (select decrypted_secret from vault.decrypted_secrets where name='amazon_daily_sync_token') token
  )
  select net.http_post(
    url := rtrim(project_url,'/') || '/functions/v1/receipt-overdue-report',
    headers := jsonb_build_object('Content-Type','application/json','x-amazon-cron-token',token),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  ) from config where project_url is not null and token is not null;
$cmd$);

notify pgrst, 'reload schema';
