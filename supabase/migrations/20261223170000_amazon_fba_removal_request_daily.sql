-- 2026-12-23 ユーザー指示：Amazonへの返送依頼は1日1回でよい（これまで20分ごと）。
-- 毎日10時（日本時間）に1回。待ち行列に仕事があるときだけ関数を呼ぶ条件は今までどおり。
-- 送ったあとの結果の確認・失敗のやり直しも、この1日1回の実行で行う（翌日の実行で確認される）。
-- 同じ名前で登録し直すと、間隔だけが変わる（中身は元の 20261218100000 と同じ）。
select cron.schedule('amazon-fba-removal-request', '0 1 * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'delivery_push_project_url') || '/functions/v1/amazon-fba-removal-request',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-amazon-cron-token', (select decrypted_secret from vault.decrypted_secrets where name = 'amazon_daily_sync_token')),
    body := '{}'::jsonb, timeout_milliseconds := 120000)
  where exists (select 1 from app.amazon_fba_removal_requests
    where state in ('waiting','submitting','submitted') and next_try_at <= now());
$job$);
