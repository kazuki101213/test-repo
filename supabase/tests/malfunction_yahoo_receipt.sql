-- 動作不良の報告からヤフオク販売に回した本体に受取評価のやることが出る。本体と一緒に届いた予備はすぐ出る。
begin;
do $test$
declare buyer uuid; worker uuid; body app.items; spare uuid; due timestamptz; lot integer:=899981;
begin
 select id into buyer from app.staff where code='AA';
 select id into worker from app.staff where code='HH';
 insert into app.items(lot_seq,title,cost_amount,marketplace,marketplace_item_id,purchased_at,purchaser_id,deliverer_id,work_stream,sales_channel)
 values(lot,'BDZ-ZW1500',5000,'ヤフオク','malfunction-yahoo-body','2026-11-24',buyer,worker,'ブルーレイ','FBA') returning * into body;
 update app.items set malfunction_reported=true, malfunction_reported_at=now()-interval '1 hour', inspected_at=now()-interval '30 minutes', malfunction_comment=E'地上波録画×
リモコン操作◯
リモコン全ボタン発光◯' where id=body.id;
 if exists(select 1 from app.receipt_evaluation_tasks where item_id=body.id) then raise exception 'Task must wait for the yahoo decision'; end if;
 update app.items set workflow_decision='yahoo', malfunction_resolved_at=now() where id=body.id;
 if not exists(select 1 from app.receipt_evaluation_tasks where item_id=body.id and completed_at is null)
 then raise exception 'Yahoo decision did not create a receipt task'; end if;
 if not exists(select 1 from app.v_receipt_evaluation_tasks where item_id=body.id)
 then raise exception 'Receipt task is not listed'; end if;
 -- A remote moved to spares after the body was inspected is due at once.
 insert into app.spare_accessories(owner_staff_id,purchaser_id,title,cost_amount,purchased_at,marketplace,marketplace_item_id,tracking_no,source_sku)
 values(buyer,buyer,'リモコン',219,'2026-11-24','ヤフオク','malfunction-yahoo-remote','368370793825',app.product_serial(body.sku,body.lot_seq)||'-AAHH-20261124-219')
 returning id into spare;
 select requested_at into due from app.v_spare_receipt_evaluation_tasks where spare_id=spare;
 if due is null then raise exception 'Spare that arrived with the body is not listed yet'; end if;
 -- A spare from an uninspected body keeps the three-day wait.
 update app.items set inspected_at=null where id=body.id;
 if exists(select 1 from app.v_spare_receipt_evaluation_tasks where spare_id=spare)
 then raise exception 'Spare from an uninspected body must wait for tracking + 3 days'; end if;
end $test$;
rollback;
