-- 2026-12-05 拡張機能に頼んだ作業が30分以上始まらない・稼働報告が7時間以上ないときに1回だけ知らせる。
begin;
do $$
declare n integer; worker uuid; buyer uuid; it uuid; op uuid := gen_random_uuid(); prof uuid := gen_random_uuid();
begin
  if app.extension_browser_label('["mercari-2"]') <> 'ブラウザ3（メルカリ2）'
     or app.extension_browser_label('["mercari-1","auctions-2","flea-2"]') <> 'ブラウザ2（メルカリ1・ヤフオク2・Yahoo!フリマ2）' then
    raise exception 'browser label wrong: %', app.extension_browser_label('["mercari-2"]');
  end if;
  -- ほかの見張りが反応しないように、既存の取り込みは最近成功したことにする
  update app.amazon_sale_poll set last_success_at = now(), lease_until = null;
  update app.amazon_seller_inventory_sync set last_snapshot_at = now(), lease_until = null;
  update app.amazon_fba_return_sync set completed_at = now(), lease_until = null;
  n := app.check_scheduled_job_health();  -- 既にあるものを片付ける（数えない）

  select id into worker from app.staff where code='DD';
  select id into buyer from app.staff where code='AA';
  perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=buyer limit 1),true);
  insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel)
  values(97101,buyer,worker,current_date,'stall test',1000,'ヤフオク','メルカリ') returning id into it;

  -- 10分前に頼んだ作業は知らせない
  insert into app.seller_operations(id,item_id,actor_id,kind,channel,account_id,expected_status,expected_updated_at,payload,created_at)
  values(op,it,buyer,'shipping_code','メルカリ','mercari-2','取引中',now(),'{}',now()-interval '10 minutes');
  n := app.check_scheduled_job_health();
  if n <> 0 then raise exception 'Fresh queued operation notified: %', n; end if;

  -- 40分たっても取られていなければ1回だけ知らせる
  update app.seller_operations set created_at = now()-interval '40 minutes' where id=op;
  n := app.check_scheduled_job_health();
  if n <> 1 then raise exception 'Stalled operation should notify once, got %', n; end if;
  if not exists (select 1 from app.sale_notices where source_key like '["job-health", "operation-queued"%' and item_id=it
                   and message like '【97101】発送コード取得が30分以上始まっていません（ブラウザ3（メルカリ2）%') then
    raise exception 'Stalled operation notice text wrong: %', (select string_agg(message,' / ') from app.sale_notices where item_id=it);
  end if;
  n := app.check_scheduled_job_health();
  if n <> 0 then raise exception 'Same stalled operation notified twice: %', n; end if;

  -- 稼働報告：6時間前は知らせない、8時間前は1回、診断用は知らせない
  insert into app.marketplace_extension_runtime_status(profile_id,version,build,mode,tracking_policy,tracking_hour,accounts,reported_at)
  values(prof,'0',gen_random_uuid(),'tracking','inventory-first',1,'["mercari-2"]',now()-interval '6 hours'),
        (gen_random_uuid(),'0',gen_random_uuid(),'diagnostic','inventory-first',1,'["mercari-1"]',now()-interval '20 hours');
  n := app.check_scheduled_job_health();
  if n <> 0 then raise exception 'Recent or diagnostic runtime notified: %', n; end if;
  update app.marketplace_extension_runtime_status set reported_at = now()-interval '8 hours' where profile_id=prof;
  n := app.check_scheduled_job_health();
  if n <> 1 then raise exception 'Stale runtime should notify once, got %', n; end if;
  n := app.check_scheduled_job_health();
  if n <> 0 then raise exception 'Same stale runtime notified twice: %', n; end if;
  -- 報告が来てまた止まったら、また知らせる
  update app.marketplace_extension_runtime_status set reported_at = now()-interval '7 hours 30 minutes' where profile_id=prof;
  n := app.check_scheduled_job_health();
  if n <> 1 then raise exception 'New stall should notify again, got %', n; end if;
end $$;
rollback;
