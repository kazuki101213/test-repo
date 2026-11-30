-- サイトで受取評価が済んでいる取引を、拡張機能がアプリにも「済み」と写せること。
begin;
do $test$
declare buyer uuid; body uuid; bundled uuid; spare uuid; other uuid; n integer;
begin
 select id into buyer from app.staff where code='AA';
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=buyer limit 1),true);
 -- まとめて取引：同じ商品IDに2台（片方は未検品）。
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,sales_channel,marketplace_item_id)
 values(991001,buyer,current_date-10,'site done body',1000,'メルカリ','メルカリ','m9910010001') returning id into body;
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,sales_channel,marketplace_item_id)
 values(991002,buyer,current_date-10,'site done bundled',1000,'メルカリ','メルカリ','m9910010001') returning id into bundled;
 insert into app.receipt_evaluation_tasks(item_id,requested_at) values(body,now()) on conflict (item_id) do nothing;
 insert into app.spare_accessories(owner_staff_id,title,cost_amount,purchased_at,marketplace,marketplace_item_id)
 values(buyer,'リモコン',0,current_date-10,'メルカリ','m9910010001') returning id into spare;
 -- 別サイトの同じIDは変えない。
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,sales_channel,marketplace_item_id)
 values(991003,buyer,current_date-10,'other market',1000,'ラクマ','メルカリ','m9910010001') returning id into other;
 n := app.extension_record_site_receipt_done('メルカリ','m9910010001');
 if n<>1 then raise exception 'Expected one task completed, got %',n;end if;
 if (select completed_at from app.receipt_evaluation_tasks where item_id=body) is null then raise exception 'Task not completed';end if;
 if not exists(select 1 from app.spare_receipt_evaluation_completions where spare_id=spare) then raise exception 'Spare not completed';end if;
 if exists(select 1 from app.v_receipt_evaluation_tasks where marketplace_item_id='m9910010001' and marketplace='メルカリ') then raise exception 'Still listed';end if;
 -- もう一度呼んでも0件（何度呼んでもよい）。
 if app.extension_record_site_receipt_done('メルカリ','m9910010001')<>0 then raise exception 'Repeat changed rows';end if;
 begin perform app.extension_record_site_receipt_done('Amazon','m9910010001'); raise exception 'Amazon accepted';
 exception when sqlstate '22023' then null; end;
 begin perform app.extension_record_site_receipt_done('メルカリ','bad id!'); raise exception 'Bad id accepted';
 exception when sqlstate '22023' then null; end;
end $test$;
rollback;
