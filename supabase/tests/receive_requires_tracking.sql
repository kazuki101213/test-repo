-- 2026-12-30 追跡番号が空の商品は受取できない。受取の画面から入れた番号は、受取と一緒に保存される。
begin;
update app.workflow_flags set enabled=true where key='receive_button';
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,tracking_no,marketplace_item_id,purchase_account_id)
select n,(select id from app.staff where code='AA'),(select id from app.staff where code='DD'),current_date-3,'receive tracking '||n,1000,'ヤフオク','メルカリ',null,'x14000'||n,'auctions-2'
from unnest(array[994001,994002,994003,994004]) n;
insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,is_accessory)
select 994002,(select id from app.staff where code='AA'),(select id from app.staff where code='DD'),current_date-3,'receive tracking remote',100,'メルカリ',true;
-- 追跡番号のない発送として登録済み
update app.items set untracked_shipping_method='定形外郵便' where lot_seq=994003;

set local role authenticated;
set local request.jwt.claim.sub='22222222-2222-2222-2222-222222222222';
do $$declare body uuid:=(select id from app.items where lot_seq=994001);request uuid:=gen_random_uuid();begin
 -- 番号が空なら、直接でも、受取の画面からでも進まない
 begin perform app.perform_inventory_action(body,'receive','受取前');raise exception 'Body without tracking was received';
 exception when invalid_parameter_value then null;end;
 begin perform app.receive_inventory_item(body,'受取前','{}');raise exception 'Empty popup was received';
 exception when invalid_parameter_value then null;end;
 begin perform app.receive_inventory_item(body,'受取前',jsonb_build_object(body,'番号 なし'));raise exception 'Bad tracking was accepted';
 exception when invalid_parameter_value then null;end;
 if (select tracking_no from app.items where id=body) is not null or (select status from app.items where id=body)<>'受取前' then raise exception 'Rejected receive changed the item';end if;
 if (select count(*) from app.receive_missing_tracking(body))<>1 then raise exception 'Missing body was not listed';end if;
 perform app.receive_inventory_item(body,'受取前',jsonb_build_object(body,'AmazonDA5105719468'),request);
 perform app.receive_inventory_item(body,'受取前',jsonb_build_object(body,'999999'),request); -- 再送は1回扱いで、番号も変えない
 if not exists(select 1 from app.items where id=body and status='検品中' and tracking_no='AmazonDA5105719468' and received_at is not null) then raise exception 'Popup tracking was not saved with receive';end if;
end $$;
do $$declare body uuid:=(select id from app.items where lot_seq=994002 and not is_accessory);remote uuid:=(select id from app.items where lot_seq=994002 and is_accessory);begin
 -- 本体と付属品の両方が空：両方の欄が要る
 if (select array_agg(item_id) from app.receive_missing_tracking(body))<>array[body,remote] then raise exception 'Body and accessory were not both listed';end if;
 begin perform app.receive_inventory_item(body,'受取前',jsonb_build_object(body,'111122223333'));raise exception 'Accessory without tracking was ignored';
 exception when invalid_parameter_value then null;end;
 if (select tracking_no from app.items where id=body) is not null then raise exception 'Half-filled popup saved a number';end if;
 perform app.receive_inventory_item(body,'受取前',jsonb_build_object(body,'111122223333',remote,'4444-5555-6666'));
 if exists(select 1 from app.items where lot_seq=994002 and (status<>'検品中' or tracking_no is null or received_at is null)) then raise exception 'Body and accessory were not received together';end if;
end $$;
do $$declare body uuid:=(select id from app.items where lot_seq=994003);begin
 -- 追跡番号のない発送は今までどおり
 if exists(select 1 from app.receive_missing_tracking(body)) then raise exception 'Untracked mail asked for a number';end if;
 perform app.receive_inventory_item(body,'受取前');
 if (select status from app.items where id=body)<>'検品中' then raise exception 'Untracked mail could not be received';end if;
end $$;
-- 担当でない人は、番号を入れることも読むこともできない
reset role;
update app.items set deliverer_id=null where lot_seq=994004;
create temp table receive_target as select id from app.items where lot_seq=994004;
grant select on receive_target to authenticated;
set local role authenticated;
do $$declare body uuid:=(select id from receive_target);begin
 begin perform app.receive_inventory_item(body,'受取前',jsonb_build_object(body,'777788889999'));raise exception 'Other staff received the item';
 exception when insufficient_privilege then null;end;
 begin perform app.receive_missing_tracking(body);raise exception 'Other staff read the item';
 exception when insufficient_privilege then null;end;
end $$;
reset role;
do $$begin
 if (select tracking_no from app.items where lot_seq=994004) is not null then raise exception 'Other staff saved a number';end if;
end $$;
rollback;
