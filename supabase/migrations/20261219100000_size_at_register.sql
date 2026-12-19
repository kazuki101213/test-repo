-- 2026-12-19 ユーザー指示：サイズ区分は登録のときに Amazon の API で入れる。10分おきの読み込みはやめる。
-- ・商品を足したとき（どの画面からでも）・ASIN を変えたときに、その場で1回だけ Edge関数 amazon-category-refresh を呼ぶ。
-- ・月1回のカテゴリの取り直し（2026-12-06 ユーザー指示）と、読めなかった商品の読み直しは、夜中の3時台だけ動かす。
-- ・配送方法を大きさごとに出すため、出品・発送の画面へ箱の大きさを渡す（seller_operation_context の package_size）。
create or replace function app.request_amazon_category_refresh()
returns void language plpgsql security definer set search_path to '' as $$
begin
  perform net.http_post(
    url := rtrim(c.project_url, '/') || '/functions/v1/amazon-category-refresh',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-amazon-cron-token', c.token),
    body := '{}'::jsonb, timeout_milliseconds := 120000)
  from (select (select decrypted_secret from vault.decrypted_secrets where name = 'delivery_push_project_url') project_url,
               (select decrypted_secret from vault.decrypted_secrets where name = 'amazon_daily_sync_token') token) c
  where c.project_url is not null and c.token is not null;
end;
$$;
revoke all on function app.request_amazon_category_refresh() from public, anon, authenticated;

create or replace function app.products_request_amazon_size()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  begin
    perform app.request_amazon_category_refresh();
  exception when others then
    raise warning 'amazon size request: %', sqlerrm;  -- 呼べなくても商品の登録は止めない（夜に読み直す）
  end;
  return null;
end;
$$;
revoke all on function app.products_request_amazon_size() from public, anon, authenticated;

-- ASIN が変わったら、前の商品の大きさを残さない
create or replace function app.reset_product_amazon_package()
returns trigger language plpgsql set search_path to '' as $$
begin
  new.package_length_mm := null; new.package_width_mm := null; new.package_height_mm := null; new.package_weight_g := null;
  new.amazon_size_tier := null; new.amazon_package_checked_at := null;
  return new;
end;
$$;
revoke all on function app.reset_product_amazon_package() from public, anon, authenticated;

drop trigger if exists products_reset_amazon_package on app.products;
create trigger products_reset_amazon_package before update of asin on app.products
  for each row when (old.asin is distinct from new.asin) execute function app.reset_product_amazon_package();
drop trigger if exists products_request_amazon_size_insert on app.products;
create trigger products_request_amazon_size_insert after insert on app.products
  for each statement execute function app.products_request_amazon_size();
drop trigger if exists products_request_amazon_size_asin on app.products;
create trigger products_request_amazon_size_asin after update of asin on app.products
  for each row when (old.asin is distinct from new.asin) execute function app.products_request_amazon_size();

do $$ begin perform cron.unschedule(jobid) from cron.job where jobname = 'amazon-category-refresh'; end $$;
select cron.schedule('amazon-category-refresh', '*/10 18 * * *', 'select app.request_amazon_category_refresh()');

create or replace function app.item_package_size(p_item_id uuid)
returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object('tier', p.amazon_size_tier, 'sidesMm', jsonb_build_array(p.package_length_mm, p.package_width_mm, p.package_height_mm), 'weightG', p.package_weight_g)
    from app.items i
    join app.products p on p.id = coalesce(i.product_id, app.catalog_product_for_item(i.id, i.asin::text))
   where i.id = p_item_id and not i.is_accessory and p.shipping_category = '小' and p.amazon_size_tier is not null
     and coalesce(app.is_admin() or i.deliverer_id = app.current_staff_id(), false);
$$;
revoke all on function app.item_package_size(uuid) from public, anon;
grant execute on function app.item_package_size(uuid) to authenticated, service_role;

do $$
declare def text := pg_get_functiondef('app.seller_operation_context(uuid)'::regprocedure);
begin
  if position('package_size' in def) = 0 then
    if position(E'''shipping_defaults'',case' in def) = 0 then raise exception 'seller_operation_context changed'; end if;
    execute replace(def, E'''shipping_defaults'',case', E'''package_size'',app.item_package_size(i.id),\n ''shipping_defaults'',case');
  end if;
end $$;
