-- 売れてから30日を過ぎた写真の整理を、毎日 日本時間4:00 に自動で行う（2026-11-30 ユーザー了承）。
-- 1回に最大150枚。Googleドライブに同じサイズの写真があることを確かめてから、アプリの保存場所から外す。
select cron.schedule('item-photo-archive-daily', '0 19 * * *', $job$
  select net.http_post(
    url := rtrim(config.project_url,'/') || '/functions/v1/item-photo-archive',
    headers := jsonb_build_object('Content-Type','application/json','x-amazon-cron-token',config.token),
    body := '{"dryRun":false,"limit":150}'::jsonb,
    timeout_milliseconds := 150000
  )
  from (
    select
      (select decrypted_secret from vault.decrypted_secrets where name='delivery_push_project_url') project_url,
      (select decrypted_secret from vault.decrypted_secrets where name='amazon_daily_sync_token') token
  ) config
  where config.project_url is not null and config.token is not null;
$job$);
