-- FBAのやることの題名：商品登録前は「商品登録お願いします。」、商品登録が済んだら「FBA納品お願いします。」（2026-12-17）。
begin;
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
insert into app.items(lot_seq, purchaser_id, deliverer_id, purchased_at, title, cost_amount, marketplace, sales_channel, tracking_no)
values (997801, (select id from app.staff where code='AA'), (select id from app.staff where code='DD'),
  current_date - 14, 'FBA registration title fixture', 1000, 'ヤフオク', 'FBA2', 'fixture-801'),
       (997802, (select id from app.staff where code='AA'), (select id from app.staff where code='DD'),
  current_date - 14, 'Mercari title fixture', 1000, 'ヤフオク', 'メルカリ', 'fixture-802');
update app.items set status='検品中' where lot_seq in (997801,997802);
update app.item_tracking_recordings set recorded_at=now()-interval '14 days'
 where item_id in (select id from app.items where lot_seq in (997801,997802));
update app.items set inspected_at=now(), status='商品登録前' where lot_seq in (997801,997802);

set local role authenticated;
set local request.jwt.claim.sub='22222222-2222-2222-2222-222222222222';
do $$begin
  if not exists(select 1 from app.v_delivery_work_tasks where lot_seq=997801 and kind='listing_due'
      and listing_request_title='商品登録お願いします。')
    then raise exception 'FBA before registration must ask for product registration'; end if;
  if not exists(select 1 from app.v_delivery_work_tasks where lot_seq=997802 and kind='listing_due'
      and listing_request_title='メルカリ出品お願いします。')
    then raise exception 'Non-FBA title changed'; end if;
  -- 納品担当者は確認結果の表を直接読めない（管理者だけ）
  if exists(select 1 from app.amazon_external_listing_checks) then raise exception 'Deliverer can read external checks'; end if;
end $$;

-- セラーセントラルで出品したのが見つかった（SKUが今の在庫と同じ）→ FBA納品お願いします。
set local role postgres;
insert into app.amazon_external_listing_checks(item_id, sku, checked_at, found_at)
select id, sku, now(), now() from app.items where lot_seq=997801;
set local role authenticated;
do $$begin
  if not exists(select 1 from app.v_delivery_work_tasks where lot_seq=997801 and kind='listing_due'
      and listing_request_title='FBA納品お願いします。')
    then raise exception 'FBA after external registration must ask for FBA delivery'; end if;
end $$;

-- SKUが変わったら、前の確認結果は使わない
set local role postgres;
update app.amazon_external_listing_checks set sku=sku||'-old' where item_id=(select id from app.items where lot_seq=997801);
set local role authenticated;
do $$begin
  if not exists(select 1 from app.v_delivery_work_tasks where lot_seq=997801 and kind='listing_due'
      and listing_request_title='商品登録お願いします。')
    then raise exception 'Stale external check for another SKU was used'; end if;
end $$;
rollback;
