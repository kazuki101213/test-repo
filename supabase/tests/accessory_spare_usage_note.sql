-- 既にある本体へ予備を付属品として登録しても、予備の利用記録がコメントに残る（2026-11-30 2521の事例）。
begin;
do $test$
declare buyer uuid; worker uuid; spare uuid; body app.items; acc app.items; result jsonb; lot integer:=899961;
begin
 select id into buyer from app.staff where code='AA';
 select id into worker from app.staff where code='HH';
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=buyer limit 1),true);
 insert into app.items(lot_seq,title,cost_amount,marketplace,marketplace_item_id,purchased_at,purchaser_id,deliverer_id,work_stream,sales_channel)
 values(lot,'4B-C20ET3',3498,'メルカリ','usage-note-body','2026-11-22',buyer,worker,'ブルーレイ','FBA') returning * into body;
 insert into app.spare_accessories(owner_staff_id,purchaser_id,title,cost_amount,purchased_at,marketplace,marketplace_item_id,usage_note)
 values(buyer,buyer,'リモコン',1680,'2026-11-27','メルカリ','usage-note-remote','2547') returning id into spare;
 result:=app.register_item_with_spare(jsonb_build_object('lot_seq',lot,'is_accessory',true,'purchaser_id',buyer,'deliverer_id',worker,
  'work_stream','付属品','purchased_at','2026-11-27','title','リモコン','cost_amount',1680,'marketplace','メルカリ',
  'marketplace_item_id','usage-note-remote','sales_channel','FBA','memo','箱なし'),spare);
 select * into strict acc from app.items where id=(result->>'id')::uuid;
 if not acc.is_accessory or acc.parent_item_id is distinct from body.id then raise exception 'Accessory was not attached'; end if;
 if acc.memo is distinct from E'箱なし\n利用記録:2547' then raise exception 'Usage note was not kept: %', acc.memo; end if;
end $test$;
rollback;
