-- 2026-12-14 やることや予備の行が無い購入も、サイトで済みと確かめたら遅れの判定で評価済みになること。
begin;
do $test$
declare buyer uuid; body uuid; n integer;
begin
 select id into buyer from app.staff where code='AA';
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=buyer limit 1),true);
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,sales_channel,marketplace_item_id)
 values(991101,buyer,current_date-30,'overdue no task',1000,'ヤフオク','ヤフオク','r9911010001') returning id into body;
 if app.purchase_receipt_evaluated('ヤフオク','r9911010001') then raise exception 'Evaluated before observation';end if;
 n := app.extension_record_site_receipt_done('ヤフオク','r9911010001');
 if n<>0 then raise exception 'No task expected, got %',n;end if;
 if not app.purchase_receipt_evaluated('ヤフオク','r9911010001') then raise exception 'Observation not counted';end if;
 -- 別サイトの同じIDは評価済みにしない。
 if app.purchase_receipt_evaluated('メルカリ','r9911010001') then raise exception 'Other market counted';end if;
 -- 何度呼んでもよい。
 if app.extension_record_site_receipt_done('ヤフオク','r9911010001')<>0 then raise exception 'Repeat changed rows';end if;
 if (select count(*) from app.site_receipt_done_observations where marketplace_item_id='r9911010001')<>1 then raise exception 'Duplicate observation';end if;
 -- アプリの利用者は表を直接読めない。
 if has_table_privilege('authenticated','app.site_receipt_done_observations','select') then raise exception 'Table readable by app users';end if;
end $test$;
rollback;
