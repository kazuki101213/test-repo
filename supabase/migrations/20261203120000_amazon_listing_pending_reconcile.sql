-- 2026-12-03：Amazon出品の登録確認を、出品画面を開いていなくても進める。
-- 10分ごとに、出品から3日以内で確認中（accepted / uncertain / submitting）の受付を、商品ごとに最新の1件だけ、最大5件、
-- amazon-listing-submit の reconcile-pending（Amazonへは読み取りだけ・送信や写真の送り直しはしない）にかける。
select cron.unschedule('amazon-listing-pending-reconcile') where exists (select 1 from cron.job where jobname = 'amazon-listing-pending-reconcile');
select cron.schedule('amazon-listing-pending-reconcile', '*/10 * * * *', $job$
  with latest as (
    select distinct on (receipt.item_id) receipt.request_id, receipt.state, receipt.created_at
    from app.amazon_listing_submissions receipt
    join app.items item on item.id = receipt.item_id
    where item.status in ('商品登録前', '出品中')
    order by receipt.item_id, receipt.created_at desc, receipt.request_id
  ), targets as (
    select request_id from latest
    where state in ('accepted', 'uncertain', 'submitting') and created_at > now() - interval '3 days'
    order by created_at
    limit 5
  ), config as (
    select
      (select decrypted_secret from vault.decrypted_secrets where name = 'delivery_push_project_url') project_url,
      (select decrypted_secret from vault.decrypted_secrets where name = 'amazon_daily_sync_token') token
  )
  select net.http_post(
    url := rtrim(config.project_url, '/') || '/functions/v1/amazon-listing-submit',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-amazon-cron-token', config.token),
    body := jsonb_build_object('action', 'reconcile-pending', 'requestId', targets.request_id),
    timeout_milliseconds := 120000
  )
  from targets cross join config
  where config.project_url is not null and config.token is not null;
$job$);
