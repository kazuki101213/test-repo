-- 2026-12-12：動作不良の原因で受取評価を止める。本体が原因（・両方・判断待ち）なら本体を送らない。リモコンが原因なら本体は送る。
begin;
select set_config('request.jwt.claim.sub',(select p.user_id from app.profiles p join app.staff s on s.id=p.staff_id where s.role='admin' and s.is_active limit 1)::text,true);
select set_config('request.jwt.claims',jsonb_build_object('sub',(select p.user_id from app.profiles p join app.staff s on s.id=p.staff_id where s.role='admin' and s.is_active limit 1),'role','authenticated')::text,true);
create temp table cause_cases(lot int, item_id text, comment text, reported boolean, expect_ready boolean) on commit drop;
insert into cause_cases values
 (991201,'mc-ok',null,false,true),
 (991202,'mc-body',E'地上波受信◯\nディスク開閉×\nリモコン操作◯\nリモコン発光◯',true,false),
 (991203,'mc-remote',E'地上波受信◯\nディスク開閉◯\nリモコン操作×\nリモコン（全ボタン）発光×',true,true),
 (991204,'mc-both',E'BD再生×\nリモコン操作×\nリモコン発光×',true,false),
 (991205,'mc-text','電源が入りません',true,false);
grant select on cause_cases to authenticated;
insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,marketplace_item_id,inspected_at,cleaned_at,malfunction_comment,malfunction_reported_at)
select lot,(select id from app.staff where code='AA'),(select id from app.staff where code='DD'),current_date,'cause test '||lot,100,'ヤフオク','メルカリ',item_id,now(),now(),comment,case when reported then now()-interval '1 hour' end
  from cause_cases;
set local role authenticated;
do $$declare c record; ctx jsonb; ready boolean;begin
 for c in select * from cause_cases loop
  ctx=app.marketplace_receipt_context('ヤフオク',c.item_id);
  ready=coalesce((ctx->'items'->0->>'receipt_ready')::boolean,false);
  if ready is distinct from c.expect_ready then raise exception 'Receipt readiness for % was %, expected %: %',c.item_id,ready,c.expect_ready,ctx;end if;
 end loop;
end $$;
reset role;
-- Gemini が「リモコン」と判断したら本体を送る。文章が書き換わったら判断し直すまで止める。
insert into app.malfunction_cause_judgments(item_id,reported_at,comment_md5,cause,reason,source)
select id,malfunction_reported_at,md5(malfunction_comment),'remote','test','gemini' from app.items where marketplace_item_id='mc-text';
set local role authenticated;
do $$begin
 if (app.marketplace_receipt_context('ヤフオク','mc-text')->'items'->0->>'receipt_ready')::boolean is not true then raise exception 'Gemini remote judgment did not release the body';end if;
end $$;
reset role;
update app.items set malfunction_comment='電源が入りません。ファンも回りません' where marketplace_item_id='mc-text';
set local role authenticated;
do $$begin
 if (app.marketplace_receipt_context('ヤフオク','mc-text')->'items'->0->>'receipt_ready')::boolean is true then raise exception 'Changed comment kept an old judgment';end if;
end $$;
rollback;
