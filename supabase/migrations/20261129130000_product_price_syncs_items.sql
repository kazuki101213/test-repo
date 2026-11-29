-- 商品リストの販売想定金額・振込想定金額を変えたら（手で変えても、価格巡回でも）、
-- まだ出品していない在庫の販売予定金額・振込予定金額も同じ値にする（2026-11-29 ユーザー指定）。
-- 対象の状態：受取前・検品中・Amazon返送依頼・商品登録前。本体だけを書き換え、同じ通番号の付属品は
-- 既存のトリガー（sync_inventory_shared_product_fields）が本体の値にそろえる。

create or replace function app.sync_product_price_to_inventory()
returns trigger
language plpgsql security definer set search_path to ''
as $$
begin
  if new.list_price is distinct from old.list_price or new.payout_estimate is distinct from old.payout_estimate then
    update app.items
       set planned_price = new.list_price, planned_payout = new.payout_estimate
     where product_id = new.id and not is_accessory
       and status in ('受取前', '検品中', 'Amazon返送依頼', '商品登録前')
       and (planned_price is distinct from new.list_price or planned_payout is distinct from new.payout_estimate);
  end if;
  return new;
end;
$$;
revoke all on function app.sync_product_price_to_inventory() from public, anon, authenticated;

drop trigger if exists products_sync_price_to_inventory on app.products;
create trigger products_sync_price_to_inventory
after update of list_price, payout_estimate on app.products
for each row execute function app.sync_product_price_to_inventory();

-- 価格巡回の書き換えは、上のトリガーに任せる（在庫の書き換えを二重に持たない）。
create or replace function app.price_patrol_apply(p_product_id uuid, p_source text, p_old_price bigint, p_new_price bigint,
  p_old_payout bigint, p_new_payout bigint, p_old_target bigint, p_new_target bigint, p_detail jsonb)
returns boolean
language plpgsql security definer set search_path to 'pg_catalog', 'app'
as $$
declare v_asin text;
begin
  if p_new_price is null or p_new_price < 1 or p_new_payout is null or p_new_payout < 0 or p_new_payout > p_new_price then
    return false;
  end if;
  update app.products
     set list_price = p_new_price, payout_estimate = p_new_payout, target_cost = p_new_target
   where id = p_product_id and is_active and list_price = p_old_price
     and payout_estimate is not distinct from p_old_payout and target_cost is not distinct from p_old_target
  returning trim(asin)::text into v_asin;
  if not found then return false; end if;
  insert into app.price_patrol_changes (product_id, asin, source, old_price, new_price, old_payout, new_payout, old_target, new_target, detail)
  values (p_product_id, v_asin, p_source, p_old_price, p_new_price, p_old_payout, p_new_payout, p_old_target, p_new_target, p_detail);
  -- 毎日の振込照合で、新しい価格から改めて確認されるようにする
  delete from app.product_payout_checks where kind = 'product' and target_id = p_product_id;
  return true;
end;
$$;
revoke all on function app.price_patrol_apply(uuid, text, bigint, bigint, bigint, bigint, bigint, bigint, jsonb) from public, anon, authenticated;
grant execute on function app.price_patrol_apply(uuid, text, bigint, bigint, bigint, bigint, bigint, bigint, jsonb) to service_role;

-- ブルーレイレコーダー（商品リストの区分「ブ」）の出品前の在庫を、今の商品リストの値にそろえる（変える前の値は控えに残す）。
create table if not exists app.backup_20261129_items_planned_bluray as
select i.id, i.product_id, i.status, i.planned_price, i.planned_payout, now() as backed_up_at
from app.items i join app.products p on p.id = i.product_id
where p.shipping_category = 'ブ' and p.list_price is not null and not i.is_accessory
  and i.status in ('受取前', '検品中', 'Amazon返送依頼', '商品登録前')
  and (i.planned_price is distinct from p.list_price or i.planned_payout is distinct from p.payout_estimate);
alter table app.backup_20261129_items_planned_bluray enable row level security;

update app.items i
   set planned_price = p.list_price, planned_payout = p.payout_estimate
  from app.products p
 where p.id = i.product_id and i.id in (select id from app.backup_20261129_items_planned_bluray);
