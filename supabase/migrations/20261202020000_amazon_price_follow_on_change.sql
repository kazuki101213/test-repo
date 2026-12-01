-- 2026-12-02 ユーザー指定：10分ごとの確認をやめ、販売予定金額（商品リストの価格に連動）が変わったときだけAmazonの価格合わせを呼ぶ。
-- 失敗したものの再確認だけ、1日1回（夜中1:13）に残す。
do $$begin perform cron.unschedule(jobid) from cron.job where jobname='amazon-price-follow';end $$;

create or replace function app.amazon_price_follow_kick()
returns void
language plpgsql security definer
set search_path to 'pg_catalog', 'app'
as $$
begin
  perform net.http_post(
    url := rtrim(project_url,'/') || '/functions/v1/amazon-price-follow',
    headers := jsonb_build_object('Content-Type','application/json','x-amazon-cron-token',token),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  )
  from (
    select (select decrypted_secret from vault.decrypted_secrets where name='delivery_push_project_url') project_url,
           (select decrypted_secret from vault.decrypted_secrets where name='amazon_daily_sync_token') token
  ) config
  where project_url is not null and token is not null
    and exists (select 1 from app.amazon_price_follow_due(1));
end;
$$;
revoke all on function app.amazon_price_follow_kick() from public, anon, authenticated;

-- 在庫の販売予定金額が変わった更新のあとに1回だけ呼ぶ（1件ずつでなく、更新文ごとに1回。通信は確定後に送られる）
create or replace function app.amazon_price_follow_after_items_update()
returns trigger
language plpgsql security definer
set search_path to 'pg_catalog', 'app'
as $$
begin
  if exists (
    select 1 from new_rows n join old_rows o on o.id = n.id
     where n.planned_price is distinct from o.planned_price
       and n.status in ('受取前', '検品中', '商品登録前')
  ) then
    perform app.amazon_price_follow_kick();
  end if;
  return null;
end;
$$;
revoke all on function app.amazon_price_follow_after_items_update() from public, anon, authenticated;

drop trigger if exists amazon_price_follow_on_change on app.items;
create trigger amazon_price_follow_on_change
  after update on app.items
  referencing old table as old_rows new table as new_rows
  for each statement execute function app.amazon_price_follow_after_items_update();

select cron.schedule('amazon-price-follow-retry', '13 16 * * *', $cmd$ select app.amazon_price_follow_kick(); $cmd$);

notify pgrst, 'reload schema';
