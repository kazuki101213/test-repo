-- 仕入れリストから開いた付属品に予備も選んだとき、両方が同じ本体の付属品になる（2026-11-30 2557の事例）。
begin;
do $test$
declare buyer uuid; worker uuid; spare uuid; draft uuid; body app.items; draft_item app.items; spare_item app.items; result jsonb; lot integer:=899971;
begin
 select id into buyer from app.staff where code='AA';
 select id into worker from app.staff where code='MM';
 if worker is null then select id into worker from app.staff where code='HH'; end if;
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=buyer limit 1),true);
 insert into app.items(lot_seq,title,cost_amount,marketplace,marketplace_item_id,purchased_at,purchaser_id,deliverer_id,work_stream,sales_channel)
 values(lot,'BDP-S1500',5600,'メルカリ','draft-acc-body','2026-11-29',buyer,worker,'ブルーレイ','FBA') returning * into body;
 insert into app.spare_accessories(owner_staff_id,purchaser_id,title,cost_amount,purchased_at,marketplace,marketplace_item_id)
 values(buyer,buyer,'リモコン',1170,'2026-11-28','メルカリ','draft-acc-remote') returning id into spare;
 insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,purchased_at,cost_amount)
 values('メルカリ','draft-acc-adapter','https://jp.mercari.com/item/draft-acc-adapter','メルカリ2','SONY ACアダプター','2026-11-29',777) returning id into draft;
 result:=app.register_item_with_spare(jsonb_build_object('lot_seq',lot,'is_accessory',true,'purchaser_id',buyer,'deliverer_id',worker,
  'work_stream','付属品','purchased_at','2026-11-29','title','ACアダプター','cost_amount',777,'marketplace','メルカリ',
  'marketplace_item_id','draft-acc-adapter','marketplace_url','https://jp.mercari.com/item/draft-acc-adapter','sales_channel','FBA',
  'source_purchase_draft_id',draft),spare);
 select * into strict draft_item from app.items where id=(result->>'id')::uuid;
 select * into strict spare_item from app.items where sku=result->>'accessory_sku';
 if draft_item.id=spare_item.id then raise exception 'Only one accessory was registered'; end if;
 if not draft_item.is_accessory or draft_item.parent_item_id is distinct from body.id or draft_item.title<>'ACアダプター'
  or draft_item.cost_amount<>777 or draft_item.marketplace_item_id<>'draft-acc-adapter' or draft_item.source_purchase_draft_id is distinct from draft
 then raise exception 'Purchase-list accessory was overwritten by the spare'; end if;
 if not spare_item.is_accessory or spare_item.parent_item_id is distinct from body.id or spare_item.title<>'リモコン'
  or spare_item.cost_amount<>1170 or spare_item.marketplace_item_id<>'draft-acc-remote' or spare_item.source_purchase_draft_id is not null
 then raise exception 'Spare accessory is wrong'; end if;
 if not exists(select 1 from app.marketplace_purchase_drafts where id=draft and state='registered' and registered_item_id=draft_item.id)
 then raise exception 'Purchase list was not linked to its own accessory'; end if;
 if not exists(select 1 from app.spare_accessories where id=spare and used_for_item_id=spare_item.id)
 then raise exception 'Spare was not allocated to its accessory'; end if;
 if (select count(*) from app.items where lot_seq=lot and is_accessory)<>2 then raise exception 'Expected two accessories'; end if;
end $test$;
rollback;
