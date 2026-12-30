-- 2026-12-30 メルカリ：自分の評価の予約で対象外にならず、予約→送信開始→完了まで進めること。
begin;
update app.workflow_flags set enabled=true where key='receive_button';
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,tracking_no,marketplace_item_id,purchase_account_id)
select v.n,(select id from app.staff where code='AA'),(select id from app.staff where code='DD'),current_date-3,v.t,1000,'メルカリ','メルカリ',v.trk,v.mid,'mercari-2'
from (values
 (995101,'delivered + tracking','561101','m1500000101'),
 (995102,'received','561102','m1500000102'),
 (995103,'unknown result','561103','m1500000103'),
 (995104,'malfunction','561104','m1500000104')
) v(n,t,trk,mid);
insert into app.mercari_arrival_confirmations(marketplace_item_id,account_id)
select x,'mercari-2' from unnest(array['m1500000101','m1500000103','m1500000104']) x;
update app.items set received_at=now() where lot_seq=995102;
update app.items set malfunction_reported=true,malfunction_reported_at=now(),malfunction_comment='電源が入らない' where lot_seq=995104;
insert into app.marketplace_extension_receipts(marketplace,marketplace_item_id,account_label,state,reserved_by)
 values('メルカリ','m1500000103','メルカリ2','unknown','11111111-1111-1111-1111-111111111111');

create function pg_temp.src(p text) returns text language sql as $$
 select e->>'receipt_source' from jsonb_array_elements(app.marketplace_receipt_context('メルカリ',p)->'items') e limit 1 $$;

do $$declare r record;a jsonb;t uuid;begin
 for r in select * from (values('m1500000101','arrival'),('m1500000102','received')) v(mid,src) loop
  if pg_temp.src(r.mid) is distinct from r.src then raise exception '% before reserve: %',r.mid,pg_temp.src(r.mid);end if;
  a:=app.marketplace_extension_receipt('reserve','メルカリ',r.mid,'メルカリ2');
  if not (a->>'eligible')::boolean then raise exception '% refused: %',r.mid,a;end if;
  t:=(a->>'token')::uuid;
  -- 予約の後も同じ根拠で評価できる（拡張機能は送信直前にここを確かめ直す）
  if pg_temp.src(r.mid) is distinct from r.src then raise exception '% after reserve: %',r.mid,pg_temp.src(r.mid);end if;
  if exists(select 1 from jsonb_array_elements(app.extension_mercari_arrival_targets()) e where e->>'marketplace_item_id'=r.mid) is not true then
   raise exception '% dropped from targets while reserved',r.mid;end if;
  -- 2回目の予約は断る
  if (app.marketplace_extension_receipt('reserve','メルカリ',r.mid,'メルカリ2')->>'eligible')::boolean then raise exception '% reserved twice',r.mid;end if;
  perform app.marketplace_extension_receipt('begin','メルカリ',r.mid,'メルカリ2',t);
  perform app.marketplace_extension_receipt('complete','メルカリ',r.mid,'メルカリ2',t,'test');
  -- 評価済みになったら対象外
  if pg_temp.src(r.mid) is not null then raise exception '% still ready after success: %',r.mid,pg_temp.src(r.mid);end if;
  if exists(select 1 from jsonb_array_elements(app.extension_mercari_arrival_targets()) e where e->>'marketplace_item_id'=r.mid) then
   raise exception '% still a target after success',r.mid;end if;
 end loop;
 -- 結果不明・動作不良は今までどおり送らない
 if pg_temp.src('m1500000103') is not null then raise exception 'unknown result became ready';end if;
 if pg_temp.src('m1500000104') is not null then raise exception 'malfunction became ready';end if;
 -- 評価済みの取引は、もう一度予約できない
 a:=app.marketplace_extension_receipt('reserve','メルカリ','m1500000101','メルカリ2');
 if (a->>'eligible')::boolean then raise exception 'succeeded item reserved again';end if;
end $$;
rollback;
