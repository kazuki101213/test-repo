-- 2026-12-18：Amazon の大きさが読めて区分が決まったら、その商品の在庫の「その他（小物・旧）」も区分に直す（請求単価は同じ通常単価）。
-- 大きさは10分ごとに40件ずつ読むため、全部そろうまで手で直さなくて済むようにする。
create or replace function app.save_amazon_package(p_product uuid, p_length_mm integer, p_width_mm integer, p_height_mm integer, p_weight_g integer)
returns boolean language plpgsql security definer set search_path to '' as $$
declare complete boolean := p_length_mm > 0 and p_width_mm > 0 and p_height_mm > 0 and p_weight_g > 0;
begin
  update app.products set
    package_length_mm = case when complete then p_length_mm else package_length_mm end,
    package_width_mm = case when complete then p_width_mm else package_width_mm end,
    package_height_mm = case when complete then p_height_mm else package_height_mm end,
    package_weight_g = case when complete then p_weight_g else package_weight_g end,
    amazon_package_checked_at = now()
  where id = p_product;
  if not found then return false; end if;
  update app.items i set work_stream = p.amazon_size_tier::app.work_stream
    from app.products p
   where p.id = p_product and i.product_id = p.id and i.work_stream = 'その他' and not i.is_accessory
     and p.shipping_category = '小' and p.work_stream is null and p.amazon_size_tier is not null;
  return true;
end;
$$;
revoke all on function app.save_amazon_package(uuid, integer, integer, integer, integer) from public, anon, authenticated;
grant execute on function app.save_amazon_package(uuid, integer, integer, integer, integer) to service_role;
select app.items_size_tier_from_product();
