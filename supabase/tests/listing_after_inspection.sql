-- 動作確認がまだの商品には、出品・FBA納品のやることを並べて出さない（2026-11-30、2502の指摘）。
begin;
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
insert into app.items(lot_seq, purchaser_id, deliverer_id, purchased_at, title, cost_amount, marketplace, sales_channel, tracking_no)
values (997701, (select id from app.staff where code='AA'), (select id from app.staff where code='DD'),
  current_date - 14, 'Listing after inspection fixture', 1000, 'ヤフオク', 'FBA2', 'fixture-701');
update app.items set status='検品中' where lot_seq=997701;
-- 追跡番号の登録から14日たったことにする（出品・納品の期限も、動作確認の期限も過ぎている）
update app.item_tracking_recordings set recorded_at=now()-interval '14 days'
 where item_id=(select id from app.items where lot_seq=997701);

set local role authenticated;
set local request.jwt.claim.sub='22222222-2222-2222-2222-222222222222';
do $$begin
  if not exists(select 1 from app.v_delivery_work_tasks where lot_seq=997701 and kind='inspection')
    then raise exception 'Inspection missing before inspection'; end if;
  if exists(select 1 from app.v_delivery_work_tasks where lot_seq=997701 and kind='listing_due')
    then raise exception 'Listing shown together with inspection (delivery)'; end if;
end $$;
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
do $$begin
  if not exists(select 1 from app.v_admin_work_deadlines where lot_seq=997701 and kind='inspection')
    then raise exception 'Admin inspection missing before inspection'; end if;
  if exists(select 1 from app.v_admin_work_deadlines where lot_seq=997701 and kind='listing')
    then raise exception 'Listing shown together with inspection (admin)'; end if;
end $$;

-- 動作確認が済んだら、出品・納品だけが出る（日数は追跡番号の登録から）
set local role postgres;
update app.items set inspected_at=now(), status='商品登録前' where lot_seq=997701;
set local role authenticated;
set local request.jwt.claim.sub='22222222-2222-2222-2222-222222222222';
do $$begin
  if exists(select 1 from app.v_delivery_work_tasks where lot_seq=997701 and kind='inspection')
    then raise exception 'Inspection still shown after inspection'; end if;
  if not exists(select 1 from app.v_delivery_work_tasks where lot_seq=997701 and kind='listing_due'
      and tracking_recorded_at < now()-interval '13 days')
    then raise exception 'Listing missing after inspection'; end if;
end $$;
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
do $$begin
  if exists(select 1 from app.v_admin_work_deadlines where lot_seq=997701 and kind='inspection')
    or not exists(select 1 from app.v_admin_work_deadlines where lot_seq=997701 and kind='listing')
    then raise exception 'Admin tasks wrong after inspection'; end if;
end $$;
rollback;
