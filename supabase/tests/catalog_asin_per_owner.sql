-- 2026-12-05 同じASINを管理者ごとに持てる。在庫は仕入担当者の管理者の商品につながり、ビューの行は増えない。
begin;
insert into app.staff(code, name, role, is_active) values ('QW', 'Second catalog admin', 'admin', true);
do $test$
declare
  aa uuid := (select id from app.staff where code='AA');
  qw uuid := (select id from app.staff where code='QW');
  ee uuid := (select id from app.staff where code='EE');
  dd uuid := (select id from app.staff where code='DD');
  p_aa uuid; p_qw uuid; i_qw uuid; i_ee uuid; i_only uuid; p_only uuid;
begin
  insert into app.products(asin, model_no, owner_staff_id) values ('B0OWNERX01', 'OWN-A', aa) returning id into p_aa;
  insert into app.products(asin, model_no, owner_staff_id) values ('B0OWNERX01', 'OWN-Q', qw) returning id into p_qw;
  -- 同じ管理者に同じASINは2件目を作れない
  begin
    insert into app.products(asin, model_no, owner_staff_id) values ('B0OWNERX01', 'OWN-A2', aa);
    raise exception 'duplicate asin for one owner accepted';
  exception when unique_violation then null;
  end;
  insert into app.products(asin, model_no, owner_staff_id) values ('B0OWNERX02', 'ONLY-A', aa) returning id into p_only;
  insert into app.items(sku, lot_seq, title, purchaser_id, deliverer_id, purchased_at, cost_amount, marketplace, sales_channel, status, asin)
    values ('998801-QWDD-20890101-10', 998801, 'q', qw, dd, '2089-01-01', 1000, '動作品Amazon返品', 'ヤフオク', '受取前', 'B0OWNERX01') returning id into i_qw;
  insert into app.items(sku, lot_seq, title, purchaser_id, deliverer_id, purchased_at, cost_amount, marketplace, sales_channel, status, asin)
    values ('998802-EEDD-20890101-10', 998802, 'e', ee, dd, '2089-01-01', 1000, '動作品Amazon返品', 'ヤフオク', '受取前', 'B0OWNERX01') returning id into i_ee;
  insert into app.items(sku, lot_seq, title, purchaser_id, deliverer_id, purchased_at, cost_amount, marketplace, sales_channel, status, asin)
    values ('998803-QWDD-20890101-10', 998803, 'o', qw, dd, '2089-01-01', 1000, '動作品Amazon返品', 'ヤフオク', '受取前', 'B0OWNERX02') returning id into i_only;
  if app.catalog_product_for_item(i_qw, 'B0OWNERX01') <> p_qw then raise exception 'admin purchaser should use own product'; end if;
  if app.catalog_product_for_item(i_ee, 'B0OWNERX01') <> p_aa then raise exception 'non-admin purchaser should use AA product'; end if;
  if app.catalog_product_for_item(i_only, 'B0OWNERX02') <> p_only then raise exception 'fallback to the other owner product'; end if;
  -- 2026-12-29 型を合わせて軽くした後も、空白の付いたASIN・空のASIN・長すぎる文字の扱いは同じ
  if app.catalog_product_for_item(i_qw, ' B0OWNERX01 ') is distinct from p_qw then raise exception 'padded asin should match'; end if;
  if app.catalog_product_for_item(i_qw, '  ') is not null or app.catalog_product_for_item(i_qw, null) is not null then raise exception 'blank asin should not match'; end if;
  if app.catalog_product_for_item(i_qw, 'B0OWNERX01EXTRA') is not null then raise exception 'longer text should not match'; end if;
  if (select count(*) from app.v_items where id in (i_qw, i_ee, i_only)) <> 3 then raise exception 'v_items rows duplicated'; end if;
  if (select count(*) from app.v_inventory_display where id in (i_qw, i_ee, i_only)) <> 3 then raise exception 'v_inventory_display rows duplicated'; end if;
  if (select model_no from app.v_items where id = i_qw) is distinct from 'OWN-Q' then raise exception 'v_items should show the owner product'; end if;
  if (select model_no from app.v_items where id = i_ee) is distinct from 'OWN-A' then raise exception 'v_items should show the AA product'; end if;
  -- 後から登録した管理者の商品へ、その管理者の仕入れの在庫を付け替える
  declare p_aa3 uuid; p_qw3 uuid; i_qw3 uuid; i_ee3 uuid;
  begin
    insert into app.products(asin, model_no, owner_staff_id) values ('B0OWNERX03', 'LATE-A', aa) returning id into p_aa3;
    insert into app.items(sku, lot_seq, title, purchaser_id, deliverer_id, purchased_at, cost_amount, marketplace, sales_channel, status, asin, product_id)
      values ('998804-QWDD-20890101-10', 998804, 'q3', qw, dd, '2089-01-01', 1000, 'ヤフオク', 'ヤフオク', '受取前', 'B0OWNERX03', p_aa3) returning id into i_qw3;
    insert into app.items(sku, lot_seq, title, purchaser_id, deliverer_id, purchased_at, cost_amount, marketplace, sales_channel, status, asin, product_id)
      values ('998805-EEDD-20890101-10', 998805, 'e3', ee, dd, '2089-01-01', 1000, 'ヤフオク', 'ヤフオク', '受取前', 'B0OWNERX03', p_aa3) returning id into i_ee3;
    insert into app.products(asin, model_no, owner_staff_id) values ('B0OWNERX03', 'LATE-Q', qw) returning id into p_qw3;
    if (select product_id from app.items where id = i_qw3) <> p_qw3 then raise exception 'admin purchase should move to own product'; end if;
    if (select product_id from app.items where id = i_ee3) <> p_aa3 then raise exception 'other purchase should stay on AA product'; end if;
  end;
end
$test$;
rollback;
