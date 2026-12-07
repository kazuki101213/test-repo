-- 2026-12-07 受取ボタン：追跡番号では受取前のまま、受取で検品中へ進み、仕入れ先へ取引メッセージを1回だけ予約する。
begin;
update app.workflow_flags set enabled=true where key='receive_button';
set local role authenticated;
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,tracking_no,marketplace_item_id,purchase_account_id)
select 993001,(select id from app.staff where code='AA'),(select id from app.staff where code='DD'),current_date-3,'receive button body',1000,'ヤフオク','メルカリ','223344','x1300000001','auctions-2';
insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,is_accessory,tracking_no,marketplace_item_id,purchase_account_id)
select 993001,(select id from app.staff where code='AA'),(select id from app.staff where code='DD'),current_date-3,'receive button accessory',100,'メルカリ',true,'556677','m1300000002','mercari-1';
-- 本体が届く前（追跡番号だけ）は受取前のまま
do $$begin
 if exists(select 1 from app.items where lot_seq=993001 and status<>'受取前') then raise exception 'Tracking alone moved an item past 受取前';end if;
end $$;
update app.items set tracking_no='223345' where lot_seq=993001 and not is_accessory;
do $$begin
 if (select status from app.items where lot_seq=993001 and not is_accessory)<>'受取前' then raise exception 'Changing tracking moved an item past 受取前';end if;
end $$;

set local request.jwt.claim.sub='22222222-2222-2222-2222-222222222222';
do $$declare v_item uuid:=(select id from app.items where lot_seq=993001 and not is_accessory);request uuid:=gen_random_uuid();begin
 perform app.perform_inventory_action(v_item,'receive','受取前',null,request);
 perform app.perform_inventory_action(v_item,'receive','受取前',null,request); -- 同じ操作IDの再送は1回扱い
 if exists(select 1 from app.items where lot_seq=993001 and (status<>'検品中' or received_at is null)) then raise exception 'Receive did not move body and accessory to 検品中';end if;
end $$;
-- 予約の中身は表の持ち主として確かめる（納品担当者は表を直接読めない）
reset role;
do $$begin
 if (select count(*) from app.supplier_operations where purpose='receipt' and item_id in (select id from app.items where lot_seq=993001))<>2 then raise exception 'Receipt messages were not queued once per purchase';end if;
 if not exists(select 1 from app.supplier_operations where purpose='receipt' and account_id='auctions-2' and external_id='x1300000001' and kind='send' and status='queued' and body like '%受取評価が少し遅れて%') then raise exception 'Yahoo receipt message missing';end if;
 if not exists(select 1 from app.supplier_operations where purpose='receipt' and account_id='mercari-1' and external_id='m1300000002') then raise exception 'Accessory receipt message missing';end if;
end $$;
set local role authenticated;
set local request.jwt.claim.sub='22222222-2222-2222-2222-222222222222';
do $$declare v_item uuid:=(select id from app.items where lot_seq=993001 and not is_accessory);begin
 -- 予約中の受取メッセージは検品完了を止めない
 perform app.perform_inventory_action(v_item,'inspection_complete','検品中');
 if (select status from app.items where id=v_item)<>'商品登録前' then raise exception 'Receipt message blocked inspection';end if;
 perform app.perform_inventory_action(v_item,'inspection_cancel','商品登録前');
 if (select status from app.items where id=v_item)<>'検品中' then raise exception 'Inspection cancel did not return to 検品中';end if;
end $$;
-- 拡張機能の取り出し：受取済みの間は送ってよい
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
do $$begin
 if jsonb_array_length(app.extension_supplier_queue(array['auctions-2','mercari-1']))<>2 then raise exception 'Extension cannot see receipt messages';end if;
end $$;
-- 手で受取前に戻したら、送っていない受取メッセージは送らない
update app.items set status='受取前' where lot_seq=993001 and not is_accessory;
do $$begin
 if (select received_at from app.items where lot_seq=993001 and not is_accessory) is not null then raise exception 'Manual 受取前 kept received_at';end if;
 if jsonb_array_length(app.extension_supplier_queue(array['auctions-2']))<>0 then raise exception 'Receipt message still current after manual 受取前';end if;
end $$;

-- 付属品の追跡番号がないときは受取できない（何も送らない）
insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,tracking_no,marketplace_item_id,purchase_account_id)
select 993002,(select id from app.staff where code='AA'),(select id from app.staff where code='DD'),current_date-3,'held body',1000,'メルカリ','メルカリ','998877','m1300000003','mercari-1';
insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,is_accessory)
select 993002,(select id from app.staff where code='AA'),(select id from app.staff where code='DD'),current_date-3,'untracked accessory',100,'メルカリ',true;
set local request.jwt.claim.sub='22222222-2222-2222-2222-222222222222';
do $$declare v_item uuid:=(select id from app.items where lot_seq=993002 and not is_accessory);begin
 begin perform app.perform_inventory_action(v_item,'receive','受取前');raise exception 'Held body was received';
 exception when invalid_parameter_value then null;end;
end $$;
reset role;
do $$begin
 if exists(select 1 from app.supplier_operations where item_id=(select id from app.items where lot_seq=993002 and not is_accessory)) then raise exception 'Held receive queued a message';end if;
end $$;

-- 切り替えを外すと従来どおり追跡番号で検品中
reset role;
update app.workflow_flags set enabled=false where key='receive_button';
set local role authenticated;
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,tracking_no)
select 993003,(select id from app.staff where code='AA'),(select id from app.staff where code='DD'),current_date-3,'legacy tracking',1000,'ヤフオク','メルカリ','112233';
do $$begin
 if (select status from app.items where lot_seq=993003)<>'検品中' then raise exception 'Flag off did not keep tracking rule';end if;
end $$;
rollback;
