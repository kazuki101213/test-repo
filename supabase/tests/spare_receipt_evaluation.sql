-- 動作不良からヤフオク販売に回した本体のリモコン（予備）に、1回だけ受取評価のやることが出ること。
-- それ以外の予備には出ないこと（2026-11-30 ユーザー指摘。予備すべてに出していたのは取り違え）。
begin;
do $test$
declare buyer uuid; other_spare uuid; plain_spare uuid; first_spare uuid; second_spare uuid; untracked uuid; fresh uuid; body_spare uuid; tracked_at timestamptz;
begin
 select id into buyer from app.staff where code='AA';
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=buyer limit 1),true);

 -- 元の本体（990001）を動作不良 → ヤフオク販売にする。
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,sales_channel,marketplace_item_id)
 values(990001,buyer,current_date-20,'yahoo body fixture',1000,'ヤフオク','FBA','s1990000901');
 update app.items set malfunction_reported=true, malfunction_reported_at=now()-interval '2 hours', malfunction_comment=E'地上波録画×
リモコン操作×
リモコン全ボタン発光○' where lot_seq=990001;
 update app.items set workflow_decision='yahoo', malfunction_resolved_at=now()-interval '1 hour' where lot_seq=990001;
 -- ヤフオク販売にしていない本体の予備や、元の番号のない予備には出さない。
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,sales_channel,marketplace_item_id)
 values(990002,buyer,current_date-20,'normal body fixture',1000,'ヤフオク','FBA','s1990000902');
 insert into app.spare_accessories(owner_staff_id,title,cost_amount,purchased_at,marketplace,marketplace_item_id,source_sku)
 values(buyer,'リモコン',300,current_date-30,'ヤフオク','s1990000903','990002-AALL-20261101-1') returning id into other_spare;
 insert into app.spare_accessories(owner_staff_id,title,cost_amount,purchased_at,marketplace,marketplace_item_id)
 values(buyer,'リモコン',300,current_date-30,'メルカリ','m1990000904') returning id into plain_spare;
 if exists(select 1 from app.v_spare_receipt_evaluation_tasks where spare_id in(other_spare,plain_spare)) then raise exception 'Spare without a yahoo malfunction body is shown';end if;
 -- ヤフオク販売にしても、コメントでリモコン関連が◯でない（×・項目なし）なら出さない。
 update app.items set malfunction_reported=true, malfunction_reported_at=now()-interval '2 hours', malfunction_comment=E'リモコン操作◯
リモコン全ボタン発光×' where lot_seq=990002;
 update app.items set workflow_decision='yahoo', malfunction_resolved_at=now()-interval '1 hour' where lot_seq=990002;
 if exists(select 1 from app.v_spare_receipt_evaluation_tasks where spare_id=other_spare) then raise exception 'Remote marked x is shown';end if;
 update app.items set malfunction_comment='録画不可。' where lot_seq=990002;
 if exists(select 1 from app.v_spare_receipt_evaluation_tasks where spare_id=other_spare) then raise exception 'Comment without remote check is shown';end if;
 update app.items set malfunction_comment=E'リモコン操作×
リモコン発光〇' where lot_seq=990002;
 if not exists(select 1 from app.v_spare_receipt_evaluation_tasks where spare_id=other_spare) then raise exception 'Old wording remote light o is not shown';end if;
 update app.items set malfunction_comment='録画不可。' where lot_seq=990002;

 -- 追跡番号あり：取れた時刻が入り、3日たつまでは出ない。
 insert into app.spare_accessories(owner_staff_id,title,cost_amount,purchased_at,marketplace,marketplace_item_id,tracking_no,source_sku)
 values(buyer,'リモコン',500,current_date,'ヤフオク','s1990000001','123456789012','990001-AALL-20261130-1') returning id,tracking_recorded_at into first_spare,tracked_at;
 if tracked_at is null then raise exception 'Tracking time was not recorded';end if;
 if exists(select 1 from app.v_spare_receipt_evaluation_tasks where spare_id=first_spare) then raise exception 'Spare shown before three days';end if;
 update app.spare_accessories set tracking_recorded_at=now()-interval '3 days 1 minute' where id=first_spare;
 -- 同じ購入のもう1件（同じ取引で2個買った）は1回にまとめる。
 insert into app.spare_accessories(owner_staff_id,title,cost_amount,purchased_at,marketplace,marketplace_item_id,tracking_no)
 values(buyer,'リモコン2',0,current_date,'ヤフオク','s1990000001','123456789012') returning id into second_spare;
 update app.spare_accessories set tracking_recorded_at=now()-interval '4 days' where id=second_spare;
 if (select count(*) from app.v_spare_receipt_evaluation_tasks where marketplace_item_id='s1990000001')<>1 then raise exception 'One purchase must show exactly once';end if;
 if not exists(select 1 from app.v_spare_receipt_evaluation_tasks where id='spare:'||first_spare and lot_seq=990001 and kind='spare') then raise exception 'Oldest spare row missing';end if;

 -- 追跡番号が無い購入は購入日から10日後に出る。
 insert into app.spare_accessories(owner_staff_id,title,cost_amount,purchased_at,marketplace,marketplace_item_id)
 values(buyer,'リモコン',300,current_date-11,'メルカリ','m1990000002') returning id into untracked;
 update app.spare_accessories set source_sku='990001-AALL-20261119-2' where id=untracked;
 insert into app.spare_accessories(owner_staff_id,title,cost_amount,purchased_at,marketplace,marketplace_item_id)
 values(buyer,'リモコン',300,current_date-5,'ヤフフリ','z1990000003') returning id into fresh;
 update app.spare_accessories set source_sku='990001-AALL-20261125-3' where id=fresh;
 if not exists(select 1 from app.v_spare_receipt_evaluation_tasks where spare_id=untracked) then raise exception 'Untracked spare never shown';end if;
 if exists(select 1 from app.v_spare_receipt_evaluation_tasks where spare_id=fresh) then raise exception 'Untracked spare shown too early';end if;

 -- 本体の購入から予備に回した付属品は、本体の受取評価で済むので出さない。
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,sales_channel,marketplace_item_id)
 values(990004,buyer,current_date-20,'body fixture',1000,'ヤフオク','メルカリ','s1990000004');
 insert into app.spare_accessories(owner_staff_id,title,cost_amount,purchased_at,marketplace,marketplace_item_id)
 values(buyer,'リモコン',0,current_date-20,'ヤフオク','s1990000004') returning id into body_spare;
 if exists(select 1 from app.v_spare_receipt_evaluation_tasks where spare_id=body_spare) then raise exception 'Body purchase spare duplicated';end if;

 -- 管理アプリの受取評価の一覧に入る。
 if not exists(select 1 from jsonb_array_elements(app.read_resource_snapshot('receipt_tasks')->'rows') r where r->>'id'='spare:'||first_spare) then raise exception 'Snapshot lacks spare receipt';end if;

 -- 完了すると同じ購入の予備すべてが済みになり、もう出ない。
 perform app.complete_spare_receipt_evaluation(second_spare);
 if (select count(*) from app.spare_receipt_evaluation_completions where spare_id in(first_spare,second_spare))<>2 then raise exception 'Completion did not cover the purchase';end if;
 if exists(select 1 from app.v_spare_receipt_evaluation_tasks where marketplace_item_id='s1990000001') then raise exception 'Completed purchase still shown';end if;
 if not app.purchase_receipt_evaluated('ヤフオク','s1990000001') then raise exception 'Completion not recognised';end if;

 -- 拡張機能で評価済みの購入も出ない。
 insert into app.marketplace_extension_receipts(marketplace,marketplace_item_id,account_label,state,reserved_by)
 values('メルカリ','m1990000002','メルカリ1','succeeded',auth.uid());
 if exists(select 1 from app.v_spare_receipt_evaluation_tasks where spare_id=untracked) then raise exception 'Extension-evaluated spare still shown';end if;

 -- 追跡番号を消すと時刻も消え、付け直すと付け直した時刻になる。
 update app.spare_accessories set tracking_no=null where id=fresh;
 if (select tracking_recorded_at from app.spare_accessories where id=fresh) is not null then raise exception 'Cleared tracking kept time';end if;
 update app.spare_accessories set tracking_no='998877665544' where id=fresh;
 if (select tracking_recorded_at from app.spare_accessories where id=fresh) is null then raise exception 'New tracking time missing';end if;
end $test$;

-- 管理者として画面の権限でも読めること、完了の関数は管理者以外に使えないこと。
set local role authenticated;
select set_config('request.jwt.claim.sub',(select p.user_id from app.profiles p join app.staff s on s.id=p.staff_id where s.code='AA' limit 1)::text,true);
do $perm$
begin
 perform count(*) from app.v_spare_receipt_evaluation_tasks;
 perform count(*) from app.spare_receipt_evaluation_completions;
end $perm$;
rollback;
