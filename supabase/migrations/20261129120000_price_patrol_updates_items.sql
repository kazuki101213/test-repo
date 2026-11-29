-- 価格巡回で商品リストの価格を変えたら、まだ出品していない在庫の販売想定・振込想定も同じ値にする（2026-11-29 ユーザー指定）。
-- 対象の状態：受取前・検品中・商品登録前（「商品登録前」より前）。出品中・販売済などは変えない。
-- 本体だけを書き換え、同じ通番号の付属品は既存のトリガー（sync_inventory_shared_product_fields）が本体の値にそろえる。
-- 本番では最初に付属品も直接書き換えたため、通番号2485（付属品が別商品No.156に紐づき）が上書きされ、本体の値に戻した（2026-11-29）。

create or replace function app.price_patrol_apply(p_product_id uuid, p_source text, p_old_price bigint, p_new_price bigint,
  p_old_payout bigint, p_new_payout bigint, p_old_target bigint, p_new_target bigint, p_detail jsonb)
returns boolean
language plpgsql security definer set search_path to 'pg_catalog', 'app'
as $$
declare v_asin text; v_items integer;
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
  -- 本体の在庫だけを書き換える。同じ通番号の付属品は既存のトリガーが本体の値にそろえる
  -- （付属品が別の商品に紐づいていると、その値で本体が上書きされるため）。
  update app.items
     set planned_price = p_new_price, planned_payout = p_new_payout
   where product_id = p_product_id and not is_accessory and status in ('受取前', '検品中', '商品登録前')
     and (planned_price is distinct from p_new_price or planned_payout is distinct from p_new_payout);
  get diagnostics v_items = row_count;
  insert into app.price_patrol_changes (product_id, asin, source, old_price, new_price, old_payout, new_payout, old_target, new_target, detail)
  values (p_product_id, v_asin, p_source, p_old_price, p_new_price, p_old_payout, p_new_payout, p_old_target, p_new_target,
    coalesce(p_detail, '{}'::jsonb) || jsonb_build_object('items', v_items));
  -- 毎日の振込照合で、新しい価格から改めて確認されるようにする
  delete from app.product_payout_checks where kind = 'product' and target_id = p_product_id;
  return true;
end;
$$;
revoke all on function app.price_patrol_apply(uuid, text, bigint, bigint, bigint, bigint, bigint, bigint, jsonb) from public, anon, authenticated;
grant execute on function app.price_patrol_apply(uuid, text, bigint, bigint, bigint, bigint, bigint, bigint, jsonb) to service_role;

-- これまでに巡回で価格を変えた商品の、まだ出品していない在庫をそろえる（変える前の値は控えに残す）。
create table if not exists app.backup_20261129_items_planned_by_patrol as
select i.id, i.product_id, i.status, i.planned_price, i.planned_payout, now() as backed_up_at
from app.items i join app.products p on p.id = i.product_id
where not i.is_accessory and i.status in ('受取前', '検品中', '商品登録前')
  and exists (select 1 from app.price_patrol_changes ch where ch.product_id = i.product_id)
  and (i.planned_price is distinct from p.list_price or i.planned_payout is distinct from p.payout_estimate);
alter table app.backup_20261129_items_planned_by_patrol enable row level security;

update app.items i
   set planned_price = p.list_price, planned_payout = p.payout_estimate
  from app.products p
 where p.id = i.product_id and i.id in (select id from app.backup_20261129_items_planned_by_patrol);
