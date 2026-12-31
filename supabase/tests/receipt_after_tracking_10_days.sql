-- 2026-12-31 追跡番号の記録から10日たった仕入れを、検品前でも受取評価する。動作確認のやることは残る。
begin;
update app.workflow_flags set enabled=true where key='receive_button';
select set_config('request.jwt.claim.sub',(select p.user_id from app.profiles p join app.staff s on s.id=p.staff_id where s.role='admin' and s.is_active limit 1)::text,true);
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('request.jwt.claim.sub'),'role','authenticated')::text,true);

create temp table fx(n int,mk text,mid text,trk text,age interval,want boolean,why text);
insert into fx values
 (996001,'ヤフオク','x1600000001','661001','10 days 1 minute',true,'10 days'),
 (996002,'ヤフオク','x1600000002','661002','9 days 23 hours',false,'under 10 days'),
 (996003,'ヤフオク','x1600000003','661003','11 days',false,'store'),
 (996004,'ヤフオク','x1600000004','661004','11 days',false,'malfunction'),
 (996005,'ヤフオク','x1600000005','661005','11 days',false,'returned'),
 (996006,'ヤフオク','x1600000006','661006','11 days',false,'damaged'),
 (996007,'ヤフオク','x1600000007','61234567890','11 days',true,'bundle a'),
 (996008,'ヤフオク','x1600000008','61234567890','11 days',true,'bundle b'),
 (996009,'ヤフフリ','z1600000009','661009','11 days',true,'flea'),
 (996010,'ラクマ','abcdefabcdefabcdefabcdefabcdef10','661010','11 days',true,'rakuma'),
 (996011,'メルカリ','m1600000011','661011','11 days',true,'mercari'),
 (996012,'メルカリ','2JaTestShopsOrder00012','661012','11 days',false,'shops'),
 (996013,'ヤフオク','x1600000013','661013','11 days',false,'already evaluated'),
 (996014,'ヤフオク','x1600000014','661014','11 days',false,'unknown result'),
 (996015,'ヤフオク','x1600000015','661015','11 days',false,'older than 60 days'),
 (996016,'ヤフオク','x1600000016','61234567899','11 days',true,'bundle, sibling recent'),
 (996017,'ヤフオク','x1600000017','61234567899','1 day',false,'bundle, recent'),
 (996018,'メルカリ','m1600000018','661018','9 days',false,'mercari under 10 days');
insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,tracking_no,marketplace_item_id,purchase_account_id)
select n,(select id from app.staff where code='AA'),(select id from app.staff where code='DD'),
 current_date-case when n=996015 then 61 else 14 end,why,1000,mk::app.marketplace,'メルカリ',trk,mid,null from fx;
-- 本体は別に買った 996001 のリモコン（別の取引、10日）
insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,tracking_no,marketplace_item_id,is_accessory,parent_item_id)
select 996001,purchaser_id,deliverer_id,purchased_at,'リモコン',500,'ヤフオク','メルカリ','661101','x1600000101',true,id from app.items where lot_seq=996001;
insert into fx values(996001,'ヤフオク','x1600000101','661101','11 days',true,'separate remote');
update app.item_tracking_recordings t set recorded_at=now()-fx.age from app.items i join fx on fx.mid=i.marketplace_item_id where t.item_id=i.id;
insert into workload_private.yahoo_auction_seller_types(auction_id,is_store) values('x1600000003',true),('x1600000001',false);
update app.items set malfunction_reported=true,malfunction_reported_at=now(),malfunction_comment='電源が入らない' where lot_seq=996004;
update app.items set returned_on=current_date where lot_seq=996005;
update app.items set has_physical_damage=true where lot_seq=996006;
insert into app.marketplace_extension_receipts(marketplace,marketplace_item_id,account_label,state,reserved_by)
 values('ヤフオク','x1600000013','t','succeeded',current_setting('request.jwt.claim.sub')::uuid),('ヤフオク','x1600000014','t','unknown',current_setting('request.jwt.claim.sub')::uuid);

create temp table before_insp as select item_id from app.v_admin_work_deadlines where kind='inspection';
select app.enqueue_tracking_overdue_receipts();
do $$begin
 if app.enqueue_tracking_overdue_receipts()<>0 then raise exception 'second enqueue added rows';end if;
end $$;

grant select on fx,before_insp to authenticated;
set local role authenticated;
do $$declare r record;item jsonb;listed boolean;a jsonb;t uuid;v uuid;begin
 for r in select * from fx loop
  item:=app.marketplace_receipt_context(r.mk::app.marketplace,r.mid)->'items'->0;
  if (item->>'receipt_ready')::boolean is distinct from r.want then raise exception '% ready: want %, got %',r.why,r.want,item;end if;
  if r.want and item->>'receipt_basis' is distinct from 'tracking_10_days' then raise exception '% basis %',r.why,item;end if;
  if r.want and item->>'receipt_source' is distinct from (case when r.mk='メルカリ' then 'received' else 'own' end) then raise exception '% source %',r.why,item;end if;
  if r.mk='メルカリ' then
   select coalesce(bool_or((e->>'received')::boolean),false) into listed from jsonb_array_elements(app.extension_mercari_arrival_targets()) e where e->>'marketplace_item_id'=r.mid;
  else
   listed:=exists(select 1 from jsonb_array_elements(app.extension_receipt_targets(r.mk::app.marketplace)) e where e->>'item_id'=r.mid);
   if listed is distinct from exists(select 1 from app.v_receipt_evaluation_tasks where marketplace_item_id=r.mid) then raise exception '% list mismatch',r.why;end if;
  end if;
  if listed is distinct from r.want then raise exception '% listed: want %, got %',r.why,r.want,listed;end if;
 end loop;

 -- 予約→送信開始→完了まで進み、二度は送らない。動作確認のやることは残る
 for r in select * from fx where want loop
  a:=app.marketplace_extension_receipt('reserve',r.mk::app.marketplace,r.mid,'t');
  if not (a->>'eligible')::boolean then raise exception '% refused %',r.why,a;end if;
  t:=(a->>'token')::uuid;
  perform app.marketplace_extension_receipt('begin',r.mk::app.marketplace,r.mid,'t',t);
  perform app.marketplace_extension_receipt('complete',r.mk::app.marketplace,r.mid,'t',t,'test');
  if exists(select 1 from app.v_receipt_evaluation_tasks where marketplace_item_id=r.mid) then raise exception '% still listed',r.why;end if;
  if (app.marketplace_extension_receipt('reserve',r.mk::app.marketplace,r.mid,'t')->>'eligible')::boolean then raise exception '% reserved twice',r.why;end if;
 end loop;
 if (select count(*) from before_insp b join app.items i on i.id=b.item_id join fx on fx.mid=i.marketplace_item_id where fx.want)<>(select count(*) from fx where want)
  then raise exception 'inspection fixture missing';end if;
 if exists(select 1 from before_insp b where not exists(select 1 from app.v_admin_work_deadlines d where d.kind='inspection' and d.item_id=b.item_id))
  then raise exception 'inspection task disappeared after evaluation';end if;
end $$;
reset role;

-- 評価済みの商品を後で検品しても、受取評価のやることは出ない
update app.items set inspected_at=now() where lot_seq=996001 and not is_accessory;
insert into app.receipt_evaluation_tasks(item_id,requested_at) select id,now() from app.items where lot_seq=996001 and not is_accessory on conflict(item_id) do update set requested_at=excluded.requested_at;
do $$begin
 if exists(select 1 from app.v_receipt_evaluation_tasks where marketplace_item_id='x1600000001') then raise exception 'evaluated item came back after inspection';end if;
end $$;
rollback;
