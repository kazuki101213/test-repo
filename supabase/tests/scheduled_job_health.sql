-- 大事な取り込みが止まったときだけ、1回だけ知らせることを確かめる（2026-12-02）。
begin;
do $$
declare n integer;
begin
  if has_function_privilege('anon', 'app.check_scheduled_job_health()', 'execute')
    or has_function_privilege('authenticated', 'app.check_scheduled_job_health()', 'execute') then
    raise exception 'Job health check is callable by a browser client';
  end if;

  insert into app.amazon_fba_return_sync(account_id, import_from) values ('amazon-1', current_date), ('amazon-2', current_date)
    on conflict (account_id) do nothing;
  -- 一度も成功していない（Amazon1）・最近成功した（Amazon2）は知らせない
  update app.amazon_sale_poll set last_success_at = null, lease_until = null where account_id = 'amazon-1';
  update app.amazon_sale_poll set last_success_at = now() - interval '10 minutes', lease_until = null where account_id = 'amazon-2';
  update app.amazon_seller_inventory_sync set last_snapshot_at = null, lease_until = null where account_id = 'amazon-1';
  update app.amazon_seller_inventory_sync set last_snapshot_at = now() - interval '2 hours', lease_until = null where account_id = 'amazon-2';
  update app.amazon_fba_return_sync set completed_at = null, lease_until = null where account_id = 'amazon-1';
  update app.amazon_fba_return_sync set completed_at = now() - interval '2 hours', lease_until = null where account_id = 'amazon-2';
  n := app.check_scheduled_job_health();
  if n <> 0 then raise exception 'Healthy or never-succeeded jobs notified: %', n; end if;

  -- 止まった3つは1回ずつ知らせる
  update app.amazon_sale_poll set last_success_at = now() - interval '2 hours' where account_id = 'amazon-2';
  update app.amazon_seller_inventory_sync set last_snapshot_at = now() - interval '31 hours' where account_id = 'amazon-2';
  update app.amazon_fba_return_sync set completed_at = now() - interval '31 hours' where account_id = 'amazon-2';
  n := app.check_scheduled_job_health();
  if n <> 3 then raise exception 'Stopped jobs should notify 3 times, got %', n; end if;
  if (select count(*) from app.sale_notices where source_key like '["job-health"%' and item_id is null) <> 3 then
    raise exception 'Job health notices were not recorded';
  end if;

  -- 同じ止まり方は2回目を知らせない
  n := app.check_scheduled_job_health();
  if n <> 0 then raise exception 'Same stall notified twice: %', n; end if;

  -- 取り込みの最中（リース有効）は知らせない
  update app.amazon_sale_poll set last_success_at = now() - interval '3 hours', lease_until = now() + interval '3 minutes' where account_id = 'amazon-2';
  n := app.check_scheduled_job_health();
  if n <> 0 then raise exception 'Leased sale poll notified: %', n; end if;
  update app.amazon_seller_inventory_sync set last_snapshot_at = now() - interval '40 hours', lease_until = now() + interval '3 minutes' where account_id = 'amazon-2';
  n := app.check_scheduled_job_health();
  if n <> 0 then raise exception 'Leased inventory sync notified: %', n; end if;
  update app.amazon_fba_return_sync set completed_at = now() - interval '40 hours', lease_until = now() + interval '3 minutes' where account_id = 'amazon-2';
  n := app.check_scheduled_job_health();
  if n <> 0 then raise exception 'Leased FBA return sync notified: %', n; end if;
  -- リースが切れたら（新しい止まり方として）知らせる
  update app.amazon_fba_return_sync set lease_until = now() - interval '1 minute' where account_id = 'amazon-2';
  n := app.check_scheduled_job_health();
  if n <> 1 then raise exception 'Expired lease should notify once, got %', n; end if;
end $$;
rollback;
