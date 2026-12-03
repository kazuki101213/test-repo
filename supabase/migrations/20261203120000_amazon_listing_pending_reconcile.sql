-- 2026-12-03：Amazon出品の登録確認を、出品画面を開いていなくても進める。
-- 10分ごとに、出品から3日以内で確認中（accepted / uncertain / submitting）の受付を、商品ごとに最新の1件だけ、最大5件、
-- amazon-listing-submit の reconcile-pending にかける。Amazonへの出品・写真の送信はしない（登録状況の読み取りと、送信しない事前チェックだけ）。
-- 同じ受付を何度も呼ばないよう、最後に自動確認した時刻（auto_checked_at）を記録し、出品から1日以内は30分、それ以降は3時間あける。
alter table app.amazon_listing_submissions add column if not exists auto_checked_at timestamptz;

select cron.unschedule(jobid) from cron.job where jobname = 'amazon-listing-pending-reconcile';
select cron.schedule('amazon-listing-pending-reconcile', '*/10 * * * *', $job$
  with latest as (
    select distinct on (receipt.item_id) receipt.request_id, receipt.state, receipt.created_at, receipt.auto_checked_at
    from app.amazon_listing_submissions receipt
    join app.items item on item.id = receipt.item_id
    where item.status in ('商品登録前', '出品中')
    order by receipt.item_id, receipt.created_at desc, receipt.request_id
  ), due as (
    select request_id from latest
    where state in ('accepted', 'uncertain', 'submitting') and created_at > now() - interval '3 days'
      and (auto_checked_at is null or auto_checked_at < now() - case when created_at > now() - interval '1 day' then interval '30 minutes' else interval '3 hours' end)
    order by auto_checked_at nulls first, created_at
    limit 5
  ), config as (
    select
      (select decrypted_secret from vault.decrypted_secrets where name = 'delivery_push_project_url') project_url,
      (select decrypted_secret from vault.decrypted_secrets where name = 'amazon_daily_sync_token') token
  ), targets as (
    -- 設定がそろっているときだけ、自動確認の時刻を書く（呼べないのに時刻だけ進めない）。
    update app.amazon_listing_submissions receipt set auto_checked_at = now()
    from due, config where receipt.request_id = due.request_id
      and config.project_url is not null and config.token is not null
    returning receipt.request_id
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
