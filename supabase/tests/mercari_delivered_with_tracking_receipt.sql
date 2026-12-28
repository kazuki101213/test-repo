-- 2026-12-29 メルカリ：追跡番号があり、配達済みを確かめた購入だけを受取評価の対象に足す。
begin;
update app.workflow_flags set enabled=true where key='receive_button';
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,tracking_no,marketplace_item_id,purchase_account_id)
select v.n,(select id from app.staff where code='AA'),(select id from app.staff where code='DD'),current_date-3,v.t,1000,'メルカリ','メルカリ',v.trk,v.mid,'mercari-2'
from (values
 (994101,'delivered + tracking','551101','m1400000101'),
 (994102,'delivered, no tracking',null,'m1400000102'),
 (994103,'tracking, not delivered','551103','m1400000103'),
 (994104,'delivered on another account','551104','m1400000104'),
 (994105,'already done on site','551105','m1400000105'),
 (994106,'already reserved','551106','m1400000106'),
 (994107,'malfunction','551107','m1400000107'),
 (994108,'damaged','551108','m1400000108'),
 (994109,'returned','551109','m1400000109'),
 (994110,'shops','551110','2JaTestShopsOrder00001'),
 (994111,'received','551111','m1400000111'),
 (994112,'two rows a','551112','m1400000112'),
 (994113,'two rows b','551113','m1400000112')
) v(n,t,trk,mid);
insert into app.mercari_arrival_confirmations(marketplace_item_id,account_id)
select x,'mercari-2' from unnest(array['m1400000101','m1400000102','m1400000105','m1400000106','m1400000107','m1400000108','m1400000109','m1400000111','m1400000112']) x;
insert into app.mercari_arrival_confirmations(marketplace_item_id,account_id) values('m1400000104','mercari-1');
insert into app.site_receipt_done_observations(market,marketplace_item_id,observed_by) values('メルカリ','m1400000105',(select id from app.staff where code='AA'));
insert into app.marketplace_extension_receipts(marketplace,marketplace_item_id,account_label,state,reserved_by)
 values('メルカリ','m1400000106','メルカリ2','unknown','11111111-1111-1111-1111-111111111111');
update app.items set malfunction_reported=true,malfunction_reported_at=now(),malfunction_comment='電源が入らない' where lot_seq=994107;
update app.items set has_physical_damage=true where lot_seq=994108;
update app.items set returned_on=current_date where lot_seq=994109;
update app.items set received_at=now() where lot_seq=994111;

create function pg_temp.src(p text) returns text language sql as $$
 select e->>'receipt_source' from jsonb_array_elements(app.marketplace_receipt_context('メルカリ',p)->'items') e limit 1 $$;
do $$declare r record;begin
 for r in select * from (values
  ('m1400000101','arrival'),('m1400000102',null),('m1400000103',null),('m1400000104',null),('m1400000105',null),
  ('m1400000106',null),('m1400000107',null),('m1400000108',null),('m1400000109',null),('2JaTestShopsOrder00001',null),('m1400000111','received')
 ) v(mid,want) loop
  if pg_temp.src(r.mid) is distinct from r.want then raise exception '% : want %, got %',r.mid,r.want,pg_temp.src(r.mid);end if;
 end loop;
end $$;

-- 予約は1回だけ。まとめて取引（在庫が2行）は今までどおり送らない
do $$declare a jsonb;b jsonb;begin
 a:=app.marketplace_extension_receipt('reserve','メルカリ','m1400000101','メルカリ2');
 if not (a->>'eligible')::boolean then raise exception 'Delivered item was refused: %',a;end if;
 b:=app.marketplace_extension_receipt('reserve','メルカリ','m1400000101','メルカリ2');
 if (b->>'eligible')::boolean then raise exception 'Reserved twice: %',b;end if;
 if (app.marketplace_extension_receipt('reserve','メルカリ','m1400000102','メルカリ2')->>'eligible')::boolean then raise exception 'No tracking was reserved';end if;
 if (app.marketplace_extension_receipt('reserve','メルカリ','m1400000112','メルカリ2')->>'eligible')::boolean then raise exception 'Two-row purchase was reserved';end if;
end $$;
-- 検品済みになったら今までどおり own
do $$begin
 update app.items set inspected_at=now() where lot_seq=994103;
 if pg_temp.src('m1400000103') is distinct from 'own' then raise exception 'Inspected route changed: %',pg_temp.src('m1400000103');end if;
end $$;
rollback;
