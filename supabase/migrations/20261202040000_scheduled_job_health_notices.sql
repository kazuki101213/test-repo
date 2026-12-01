-- 2026-12-02 ユーザー指示：「定期実行の通知はものによる。通知が多いとよろしくないので、考えて追加して」
-- 止まると実害が大きい取り込みだけを15分ごとに見て、止まったら管理者へ1回だけ知らせる（お知らせ＋管理者プッシュ）。
--   1) Amazonの売れた注文の取り込み（5分ごと）：最後の成功から90分以上 → 売れた商品が取引中にならない
--   2) Amazonの出品一覧の取り込み（1日1回）：最後の取り込みから30時間以上 → 在庫の照合が古くなる
--   3) FBA返品の取り込み（1日1回）：最後の完了から30時間以上 → 返品が登録されない
-- 一度も成功していないアカウント・停止中のアカウント（2026-12時点のAmazon1）は見ない（毎回通知になるため）。
-- 取り込みの最中（リースが有効）のものは、遅れているだけなので見ない（2026-12-02 Codex検証の指摘）。
-- 限界：この見張り自体（pg_cron）が止まったときは知らせられない。
-- 同じ止まり方（最後の成功時刻が同じ）には1回だけ知らせる。直ったときの通知は出さない（通知を増やさないため）。
-- 価格巡回・請求書LINE・振込の取り込み・写真の保管などは、遅れても次の回で取り戻せるか、人が使うときに気づけるので見ない。

create or replace function app.check_scheduled_job_health()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  sent integer := 0;
  r record;
  label text;
begin
  for r in
    select account_id, last_success_at, last_error from app.amazon_sale_poll
    where last_success_at is not null and last_success_at < now() - interval '90 minutes'
      and (lease_until is null or lease_until < now())
  loop
    label := replace(r.account_id, 'amazon-', 'Amazon');
    if app.record_sale_notice(
      jsonb_build_array('job-health', 'amazon-sale-poll', r.account_id, r.last_success_at)::text, null,
      left(label || 'の売れた注文の取り込みが止まっています（最後の成功 '
        || to_char(r.last_success_at at time zone 'Asia/Tokyo', 'MM/DD HH24:MI') || '）。売れた商品が取引中にならず、販売通知も届きません'
        || coalesce('｜' || nullif(btrim(r.last_error), ''), ''), 250)) then
      sent := sent + 1;
    end if;
  end loop;

  for r in
    select account_id, last_snapshot_at, last_error from app.amazon_seller_inventory_sync
    where not coalesce(account_suspended, false)
      and last_snapshot_at is not null and last_snapshot_at < now() - interval '30 hours'
      and (lease_until is null or lease_until < now())
  loop
    label := replace(r.account_id, 'amazon-', 'Amazon');
    if app.record_sale_notice(
      jsonb_build_array('job-health', 'amazon-seller-inventory', r.account_id, r.last_snapshot_at)::text, null,
      left(label || 'の出品一覧の取り込みが止まっています（最後の取り込み '
        || to_char(r.last_snapshot_at at time zone 'Asia/Tokyo', 'MM/DD HH24:MI') || '）。在庫とAmazonの出品の照合が古いままです'
        || coalesce('｜' || nullif(btrim(r.last_error), ''), ''), 250)) then
      sent := sent + 1;
    end if;
  end loop;

  for r in
    select account_id, completed_at, last_error from app.amazon_fba_return_sync
    where completed_at is not null and completed_at < now() - interval '30 hours'
      and (lease_until is null or lease_until < now())
  loop
    label := replace(r.account_id, 'amazon-', 'Amazon');
    if app.record_sale_notice(
      jsonb_build_array('job-health', 'amazon-fba-returns', r.account_id, r.completed_at)::text, null,
      left(label || 'のFBA返品の取り込みが止まっています（最後の完了 '
        || to_char(r.completed_at at time zone 'Asia/Tokyo', 'MM/DD HH24:MI') || '）。返品が在庫に登録されません'
        || coalesce('｜' || nullif(btrim(r.last_error), ''), ''), 250)) then
      sent := sent + 1;
    end if;
  end loop;

  return sent;
end
$$;

revoke all on function app.check_scheduled_job_health() from public, anon, authenticated;

select cron.schedule('scheduled-job-health', '7,22,37,52 * * * *', $cmd$ select app.check_scheduled_job_health(); $cmd$);
