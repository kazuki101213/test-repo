-- 2026-12-07 受取の取引メッセージはヤフフリ・ラクマにも送る。メルカリは受取を押した取引を受取評価してよい。
begin;
update app.workflow_flags set enabled=true where key='receive_button';
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,tracking_no,marketplace_item_id,purchase_account_id)
values
 (993101,(select id from app.staff where code='AA'),(select id from app.staff where code='DD'),current_date-3,'flea body',1000,'ヤフフリ','メルカリ','441101','z1300000101','flea-2'),
 (993102,(select id from app.staff where code='AA'),(select id from app.staff where code='DD'),current_date-3,'rakuma body',1000,'ラクマ','メルカリ','441102','r1300000102','rakuma-1'),
 (993103,(select id from app.staff where code='AA'),(select id from app.staff where code='DD'),current_date-3,'mercari body',1000,'メルカリ','メルカリ','441103','m1300000103','mercari-1'),
 (993104,(select id from app.staff where code='AA'),(select id from app.staff where code='DD'),current_date-3,'mercari waiting',1000,'メルカリ','メルカリ','441104','m1300000104','mercari-2');

-- 受取前のメルカリはまだ評価しない（配達済みの記録もない）
do $$begin
 if app.mercari_received_ready((select i from app.items i where lot_seq=993103)) then raise exception 'Unreceived Mercari item was ready';end if;
end $$;

set local role authenticated;
set local request.jwt.claim.sub='22222222-2222-2222-2222-222222222222';
do $$declare n int;begin
 foreach n in array array[993101,993102,993103] loop
  perform app.perform_inventory_action((select id from app.items where lot_seq=n),'receive','受取前');
 end loop;
end $$;
reset role;
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
do $$begin
 if not exists(select 1 from app.supplier_operations where purpose='receipt' and marketplace='ヤフフリ' and account_id='flea-2' and external_id='z1300000101' and body like '%受取評価が少し遅れて%') then raise exception 'Yahoo flea receipt message missing';end if;
 if not exists(select 1 from app.supplier_operations where purpose='receipt' and marketplace='ラクマ' and account_id='rakuma-1' and external_id='r1300000102') then raise exception 'Rakuma receipt message missing';end if;
 if not exists(select 1 from app.supplier_operations where purpose='receipt' and marketplace='メルカリ' and account_id='mercari-1' and external_id='m1300000103') then raise exception 'Mercari receipt message missing';end if;
 -- メルカリは受取を押した取引だけ受取評価の準備ができる
 if not app.mercari_received_ready((select i from app.items i where lot_seq=993103)) then raise exception 'Received Mercari item not ready';end if;
 if app.mercari_received_ready((select i from app.items i where lot_seq=993104)) then raise exception 'Unreceived Mercari item became ready';end if;
 if app.mercari_received_ready((select i from app.items i where lot_seq=993101)) then raise exception 'Non-Mercari item became ready for Mercari receipt';end if;
 if (select e->>'receipt_source' from jsonb_array_elements(app.marketplace_receipt_context('メルカリ','m1300000103')->'items') e) is distinct from 'received'
 then raise exception 'Receipt context did not use the receive button: %',app.marketplace_receipt_context('メルカリ','m1300000103');end if;
 if (select (e->>'receipt_ready')::boolean from jsonb_array_elements(app.marketplace_receipt_context('メルカリ','m1300000104')->'items') e) then raise exception 'Waiting Mercari item was ready';end if;
end $$;

-- 拡張機能の対象：受取済みの取引に received=true（配達済みの表示を待たない）、まだの取引は false
set local role authenticated;
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
do $$declare t jsonb:=app.extension_mercari_arrival_targets();begin
 if not exists(select 1 from jsonb_array_elements(t) e where e->>'marketplace_item_id'='m1300000103' and (e->>'received')::boolean) then raise exception 'Received trade not flagged: %',t;end if;
 if not exists(select 1 from jsonb_array_elements(t) e where e->>'marketplace_item_id'='m1300000104' and not (e->>'received')::boolean) then raise exception 'Waiting trade flagged: %',t;end if;
end $$;
reset role;
-- 検品済みになったら今までどおり 'own'（受取評価の流れは変えない）
do $$begin
 update app.items set inspected_at=now() where lot_seq=993103;
 if app.mercari_received_ready((select i from app.items i where lot_seq=993103)) then raise exception 'Inspected item stayed on the received path';end if;
end $$;
rollback;
