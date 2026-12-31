-- 2026-12-31：本体とリモコン（結び付いた付属品）の動作確認は別々。両方済むまで、済んだ方も一緒に管理アプリの一覧に残る。
begin;
create or replace function app.accessory_inspection_started_at() returns timestamptz
language sql immutable parallel safe set search_path to '' as $$ select now() - interval '1 day' $$;
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';

insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,marketplace_item_id,sales_channel,tracking_no)
select n,(select id from app.staff where code='AA'),(select id from app.staff where code='DD'),current_date-10,
  'Separate inspection body',1000,'メルカリ','m99770000'||n,'メルカリ','body-tracking'
from generate_series(997701,997706) n;
insert into app.items(sku,lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,marketplace_item_id,sales_channel,tracking_no,is_accessory,parent_item_id)
select n||'a-AADD-20261001-100',n,p.purchaser_id,p.deliverer_id,p.purchased_at,'リモコン',100,'メルカリ','m99771000'||n,'メルカリ','accessory-tracking',true,p.id
from generate_series(997701,997706) n join app.items p on p.lot_seq=n and not p.is_accessory;
update app.items set status='検品中' where lot_seq between 997701 and 997706 and not is_accessory;
update app.item_tracking_recordings t set recorded_at=now()-interval '5 days' from app.items i where i.id=t.item_id and i.lot_seq between 997701 and 997706;
update app.item_tracking_recordings t set recorded_at=now()-interval '1 day' from app.items i where i.id=t.item_id and (i.lot_seq=997706 or (i.lot_seq=997705 and i.is_accessory));
-- 997703：この決まりの前に、本体だけ検品した商品。付属品は今までどおり済んだものとする
update app.items set inspected_at=now()-interval '2 days',status='商品登録前' where lot_seq=997703 and not is_accessory;

create temp table ids as select lot_seq,is_accessory,id from app.items where lot_seq between 997701 and 997706;
grant select on ids to authenticated;
create function pg_temp.shown(p_lot int) returns text language sql as $$
  select string_agg((case when i.is_accessory then '付属品' else '本体' end)||case when v.inspection_done then '済' else '未' end,',' order by i.is_accessory)
  from app.v_admin_work_deadlines v join ids i on i.id=v.item_id where v.kind='inspection' and i.lot_seq=p_lot $$;
create function pg_temp.state(p_lot int) returns text language sql as $$
  select accessory_inspection from app.v_delivery_tasks where id=(select id from ids where lot_seq=p_lot and is_accessory) $$;

set local role authenticated;
do $$
declare body uuid:=(select id from ids where lot_seq=997701 and not is_accessory);
  remote uuid:=(select id from ids where lot_seq=997701 and is_accessory);
  body2 uuid:=(select id from ids where lot_seq=997702 and not is_accessory);
  remote2 uuid:=(select id from ids where lot_seq=997702 and is_accessory);
  body4 uuid:=(select id from ids where lot_seq=997704 and not is_accessory);
  receipts int; r jsonb;
begin
  if pg_temp.shown(997701) is distinct from '本体未,付属品未' then raise exception 'Start: %',pg_temp.shown(997701); end if;
  if pg_temp.shown(997703) is not null or pg_temp.state(997703) is not null then raise exception 'Old inspections reappeared: %',pg_temp.shown(997703); end if;

  -- 追跡番号が新しい付属品も、本体が出ていれば一緒に出る。どちらも3日たっていなければ出ない
  if pg_temp.shown(997705) is distinct from '本体未,付属品未' or pg_temp.shown(997706) is not null then raise exception 'Newer accessory: %, %',pg_temp.shown(997705),pg_temp.shown(997706); end if;

  -- 本体だけ検品：付属品は残り、本体も「済」で一緒に出る
  perform app.perform_inventory_action(body,'inspection_complete','検品中');
  if pg_temp.shown(997701) is distinct from '本体済,付属品未' then raise exception 'Body only: %',pg_temp.shown(997701); end if;
  if pg_temp.state(997701) is distinct from 'pending' then raise exception 'Accessory button missing after body: %',pg_temp.state(997701); end if;
  select x into r from jsonb_array_elements(app.read_resource_snapshot('admin_inspection_tasks')->'rows') x where x->>'id'=remote::text;
  if r->>'action_item_id' is distinct from body::text or r->'inspection_done' is distinct from 'false'::jsonb
    or r->'waiting_for_parts' is distinct from 'true'::jsonb then raise exception 'Snapshot row: %',r; end if;

  -- 付属品も検品：両方とも消える。付属品の検品で状態・受取評価の印・受取評価の作業は動かない
  select count(*) into receipts from app.receipt_evaluation_tasks where item_id in (body,remote);
  perform app.set_accessory_inspection(remote,true);
  perform app.set_accessory_inspection(remote,true);
  if pg_temp.shown(997701) is not null or pg_temp.state(997701) is distinct from 'done' then raise exception 'Both done: %',pg_temp.shown(997701); end if;
  if (select status from app.items where id=body)<>'商品登録前' or (select status from app.items where id=remote)<>'商品登録前'
    or (select inspected_at from app.items where id=remote) is not null
    or (select count(*) from app.receipt_evaluation_tasks where item_id in (body,remote))<>receipts then
    raise exception 'Accessory inspection moved a status or a receipt evaluation'; end if;

  -- 取消で戻る。出品中に進んでも、付属品が残っていれば出る
  perform app.set_accessory_inspection(remote,false);
  if pg_temp.shown(997701) is distinct from '本体済,付属品未' then raise exception 'Accessory cancel: %',pg_temp.shown(997701); end if;
  update app.items set status='出品中' where id=body;
  if pg_temp.shown(997701) is distinct from '本体済,付属品未' or pg_temp.state(997701) is distinct from 'pending' then raise exception 'Listed body hid the accessory: %',pg_temp.shown(997701); end if;
  perform app.set_accessory_inspection(remote,true);
  if pg_temp.shown(997701) is not null then raise exception 'Listed and done: %',pg_temp.shown(997701); end if;

  -- 付属品が先：本体が残り、付属品は「済」。検品中の本体は進まない。本体の検品取消で付属品の記録は消えない
  perform app.set_accessory_inspection(remote2,true);
  if pg_temp.shown(997702) is distinct from '本体未,付属品済' or (select status from app.items where id=body2)<>'検品中' then raise exception 'Accessory first: %',pg_temp.shown(997702); end if;
  perform app.perform_inventory_action(body2,'inspection_complete','検品中');
  if pg_temp.shown(997702) is not null then raise exception 'Second pair done: %',pg_temp.shown(997702); end if;
  perform app.perform_inventory_action(body2,'inspection_cancel','商品登録前');
  if pg_temp.shown(997702) is distinct from '本体未,付属品済' then raise exception 'Body cancel: %',pg_temp.shown(997702); end if;

  -- 動作不良の報告で一覧から外れ、取り消すと両方戻る
  perform app.perform_inventory_action(body4,'report','検品中','電源が入らない');
  if pg_temp.shown(997704) is not null or pg_temp.state(997704) is not null then raise exception 'Malfunction: %',pg_temp.shown(997704); end if;
  perform app.perform_inventory_action(body4,'report_cancel','動作不良');
  if pg_temp.state(997704) is distinct from 'pending' then raise exception 'Malfunction cancel: %',pg_temp.state(997704); end if;

  -- 本体は今までのボタンだけ、付属品は新しい入口だけ
  begin perform app.set_accessory_inspection(body2,true); raise exception 'Body accepted'; exception when invalid_parameter_value then null; end;
  begin perform app.perform_inventory_action(remote2,'inspection_complete','検品中'); raise exception 'Accessory accepted by body action'; exception when invalid_parameter_value then null; end;
end $$;

-- ストア購入の本体・Amazonで買ったリモコンでも、片方だけ隠れず一緒に出る
reset role;
update app.items set marketplace='ヤフオク',marketplace_item_id='w9977004',marketplace_url='https://buy.auctions.yahoo.co.jp/order/status?auctionId=w9977004' where id=(select id from ids where lot_seq=997704 and not is_accessory);
insert into workload_private.yahoo_auction_seller_types(auction_id,is_store) values('w9977004',true);
update app.items set marketplace='Amazon' where id=(select id from ids where lot_seq=997704 and is_accessory);
set local role authenticated;
do $$ begin
  if (select count(*) from jsonb_array_elements(app.read_resource_snapshot('admin_inspection_tasks')->'rows') r where r->>'lot_seq'='997704' and r->'inspection_done'='false'::jsonb)<>2
    then raise exception 'Store body or Amazon remote hidden from its pair'; end if;
end $$;

-- 担当の納品担当者は押せて、ほかの人は押せない。受取前は押せない
set local request.jwt.claim.sub='22222222-2222-2222-2222-222222222222';
do $$ declare remote uuid:=(select id from ids where lot_seq=997704 and is_accessory); begin
  perform app.set_accessory_inspection(remote,true);
  if pg_temp.state(997704) is distinct from 'done' then raise exception 'Deliverer could not record'; end if;
  perform app.set_accessory_inspection(remote,false);
end $$;
reset role;
update app.items set deliverer_id=(select id from app.staff where code='AA') where lot_seq=997704 and not is_accessory;
update app.workflow_flags set enabled=true where key='receive_button';
set local role authenticated;
do $$ begin
  begin perform app.set_accessory_inspection((select id from ids where lot_seq=997704 and is_accessory),true); raise exception 'Another deliverer recorded'; exception when insufficient_privilege then null; end;
end $$;
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
do $$ begin
  update app.items set status='受取前' where id=(select id from ids where lot_seq=997704 and not is_accessory);
  begin perform app.set_accessory_inspection((select id from ids where lot_seq=997704 and is_accessory),true); raise exception 'Recorded before receipt'; exception when invalid_parameter_value then null; end;
end $$;
rollback;
