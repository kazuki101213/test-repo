-- Amazonの返品の自動返送依頼（2026-12-18）：待ち行列・状態の進め方・出せなかったときのやること。
begin;
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
insert into app.items(lot_seq, purchaser_id, deliverer_id, purchased_at, title, cost_amount, marketplace, sales_channel)
values (997901, (select id from app.staff where code='AA'), (select id from app.staff where code='DD'),
  current_date, 'auto removal fixture A', 0, 'Amazon返品', 'FBA2'),
       (997902, (select id from app.staff where code='AA'), (select id from app.staff where code='DD'),
  current_date, 'auto removal fixture B', 0, 'Amazon返品', 'FBA2');
update app.items set status='Amazon返送依頼' where lot_seq in (997901,997902) and status<>'Amazon返送依頼';
insert into app.amazon_fba_removal_requests(item_id, account_id, source_sku, merchant_order_id)
select id, 'amazon-2', 'SRC-'||lot_seq, 'RTEST'||(lot_seq-997900) from app.items where lot_seq in (997901,997902);

-- 取り込みが a の行を作ったら待ち行列に入れる（関数に組み込まれている）
do $$begin
  if position('app.amazon_fba_removal_requests' in pg_get_functiondef('app.import_amazon_fba_customer_returns(text,uuid,text,jsonb)'::regprocedure)) = 0
    then raise exception 'Import does not enqueue removal requests'; end if;
end $$;

-- 一般の利用者は待ち行列の関数を呼べない
set local role authenticated;
do $$begin
  begin perform app.claim_amazon_fba_removal_requests(5); raise exception 'authenticated could claim';
  exception when insufficient_privilege then null; end;
end $$;

set local role service_role;
do $$
declare jobs jsonb; job jsonb; second jsonb;
begin
  jobs := app.claim_amazon_fba_removal_requests(10);
  if jsonb_array_length(jobs) < 2 then raise exception 'Expected both fixtures to be claimed: %', jobs; end if;
  if not exists(select 1 from jsonb_array_elements(jobs) j where j->>'merchant_order_id'='RTEST1' and j ? 'address')
    then raise exception 'Claim must include the address key'; end if;
  -- 借りている間は二重に借りない
  second := app.claim_amazon_fba_removal_requests(10);
  if exists(select 1 from jsonb_array_elements(second) j where j->>'merchant_order_id' in ('RTEST1','RTEST2'))
    then raise exception 'Leased rows were claimed twice'; end if;

  -- A：送信 → 受付 → 成功で「発送依頼済」と同じ扱い
  select j into job from jsonb_array_elements(jobs) j where j->>'merchant_order_id'='RTEST1';
  if not app.update_amazon_fba_removal_request((job->>'item_id')::uuid, (job->>'lease_id')::uuid, 'submitting', p_quantity_kind=>'unsellable')
    then raise exception 'submitting failed'; end if;
  if not app.update_amazon_fba_removal_request((job->>'item_id')::uuid, (job->>'lease_id')::uuid, 'submitted', p_feed_id=>'50134020804')
    then raise exception 'submitted failed'; end if;
  -- 借りた印が消えたので、もう同じ印では書けない
  if app.update_amazon_fba_removal_request((job->>'item_id')::uuid, (job->>'lease_id')::uuid, 'done')
    then raise exception 'Stale lease was accepted'; end if;
  update app.amazon_fba_removal_requests set next_try_at=now()-interval '1 minute' where merchant_order_id='RTEST1';
  select j into job from jsonb_array_elements(app.claim_amazon_fba_removal_requests(10)) j where j->>'merchant_order_id'='RTEST1';
  if job->>'state' <> 'submitted' or job->>'feed_id' <> '50134020804' then raise exception 'Submitted job not reclaimed: %', job; end if;
  perform app.update_amazon_fba_removal_request((job->>'item_id')::uuid, (job->>'lease_id')::uuid, 'done');
  if not exists(select 1 from app.items where lot_seq=997901 and status='検品中' and return_request_completed_at is not null)
    then raise exception 'Done removal must move the item to 検品中'; end if;

  -- B：出せなかった → manual
  select j into job from jsonb_array_elements(jobs) j where j->>'merchant_order_id'='RTEST2';
  perform app.update_amazon_fba_removal_request((job->>'item_id')::uuid, (job->>'lease_id')::uuid, 'manual', p_detail=>'テストの理由');
  if not exists(select 1 from app.amazon_fba_removal_requests where merchant_order_id='RTEST2' and state='manual' and manual_reason='テストの理由')
    then raise exception 'Manual state not saved'; end if;
end $$;

-- 納品担当者のやること「返送依頼お願いします。」（kind removal_request）
set local role authenticated;
set local request.jwt.claim.sub='22222222-2222-2222-2222-222222222222';
do $$begin
  if not exists(select 1 from app.v_delivery_work_tasks where lot_seq=997902 and kind='removal_request')
    then raise exception 'Deliverer task missing'; end if;
  if exists(select 1 from app.v_delivery_work_tasks where lot_seq=997901 and kind='removal_request')
    then raise exception 'Done removal must not create a task'; end if;
  begin perform app.admin_amazon_removal_tasks(); raise exception 'Deliverer could read admin removal tasks';
  exception when insufficient_privilege then null; end;
end $$;

-- 管理者のやること「返送依頼」と「完了」
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
do $$
declare tasks jsonb;
begin
  tasks := app.admin_amazon_removal_tasks();
  if not exists(select 1 from jsonb_array_elements(tasks) t where t->>'source_sku'='SRC-997902' and t->>'reason'='テストの理由')
    then raise exception 'Admin task missing: %', tasks; end if;
  perform app.complete_amazon_removal_task((select id from app.items where lot_seq=997902));
  if exists(select 1 from jsonb_array_elements(app.admin_amazon_removal_tasks()) t where t->>'source_sku'='SRC-997902')
    then raise exception 'Completed admin task still listed'; end if;
end $$;
set local role postgres;
do $$begin
  if not exists(select 1 from app.items where lot_seq=997902 and status='検品中' and return_request_completed_at is not null)
    then raise exception 'Admin completion must move the item to 検品中'; end if;
end $$;
rollback;
