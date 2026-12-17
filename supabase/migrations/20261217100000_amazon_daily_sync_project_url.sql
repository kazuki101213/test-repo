-- 3アプリ化（2026-12-17）：Amazonの毎日の同期の呼び出し先を、プロジェクトの直書きから Vault の delivery_push_project_url に変える。
-- ほかの定期実行と同じ組み立て方。呼び出す時刻・中身は変えない。
select cron.schedule('amazon-daily-inventory-sync', '0 16 * * *', $job$
  with config as (
    select nullif(btrim((select decrypted_secret from vault.decrypted_secrets where name='delivery_push_project_url')),'') project_url,
           nullif(btrim((select decrypted_secret from vault.decrypted_secrets where name='amazon_daily_sync_token')),'') token
  )
  select net.http_post(
    url := rtrim(project_url,'/') || '/functions/v1/amazon-payments',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-amazon-cron-token', token),
    body := '{"action":"daily"}'::jsonb,
    timeout_milliseconds := 120000
  ) from config where project_url is not null and token is not null;
$job$);
