-- 2026-12-05 ユーザー指示：同じ商品（ASIN）を長部一輝と石嶋俊紀の両方の商品リストに登録できるようにする。
-- 商品リストの決まりを「ASINは全体で1件」から「管理者ごとにASINは1件」に変える。
-- 仕入れた品物（在庫）がどの管理者の商品につながるか（ユーザー決定）：仕入担当者が管理者（石嶋俊紀など）ならその人の商品、
-- それ以外（石川秀樹など）は長部一輝（AA）の商品。その管理者の商品がなければ、もう一方の商品。

-- 仕入担当者 → 商品リストの管理者
create or replace function app.catalog_owner_for_staff(p_staff uuid)
returns uuid language sql stable security definer set search_path to '' as $$
  select coalesce(
    (select s.id from app.staff s where s.id = p_staff and s.role = 'admin' and s.is_active),
    (select s.id from app.staff s where s.code = 'AA'));
$$;

-- 在庫の品物（id と ASIN）から、つなぐ商品を1件に決める（その管理者の商品を優先、次に有効な商品、古い順）。
create or replace function app.catalog_product_for_item(p_item uuid, p_asin text)
returns uuid language sql stable security definer set search_path to '' as $$
  select p.id from app.products p
   where p.asin = nullif(btrim(p_asin), '')
   order by (p.owner_staff_id = app.catalog_owner_for_staff((select i.purchaser_id from app.items i where i.id = p_item))) desc,
            p.is_active desc, p.created_at, p.id
   limit 1;
$$;
-- ログインしている人が登録するときの商品リストの管理者（DBのトリガー set_product_catalog_owner と同じ決め方）。
create or replace function app.my_catalog_owner()
returns uuid language sql stable security definer set search_path to '' as $$
  select case when app.is_admin() then app.current_staff_id() else (select s.id from app.staff s where s.code = 'AA') end;
$$;
revoke all on function app.my_catalog_owner() from public, anon;
grant execute on function app.my_catalog_owner() to authenticated;
revoke all on function app.catalog_owner_for_staff(uuid) from public, anon;
revoke all on function app.catalog_product_for_item(uuid, text) from public, anon;
grant execute on function app.catalog_owner_for_staff(uuid) to authenticated, service_role;
grant execute on function app.catalog_product_for_item(uuid, text) to authenticated, service_role;

-- ASINの変更で在庫の商品を決め直すとき、仕入担当者の管理者の商品を選ぶ。
create or replace function app.resolve_inventory_asin_product()
returns trigger language plpgsql set search_path to pg_catalog, app as $function$
declare
  matching_product uuid;
begin
  if coalesce(app.current_role() in ('admin','purchaser'), false) then
    if new.asin is not null then
      matching_product := app.catalog_product_for_item(new.id, new.asin);
      if matching_product is not null then
        perform 1 from app.products where id = matching_product for share;
        new.product_id := matching_product;
      end if;
    end if;
  end if;
  return new;
end;
$function$;

-- ASINで商品を探していた所を、上の決め方に置き換える（同じASINの商品が2件あっても、行が増えたりエラーになったりしない）。
do $rewrite$
declare
  r record;
  src text;
  next_src text;
  opts text;
begin
  for r in select * from (values
    ('v','app.v_items','(p.asin = i.asin)','(p.id = app.catalog_product_for_item(i.id, (i.asin)::text))'),
    ('v','app.v_delivery_catalog','(asin_product.asin = i_1.asin)','(asin_product.id = app.catalog_product_for_item(i_1.id, (i_1.asin)::text))'),
    ('v','app.v_delivery_catalog','(p.asin = i_1.asin)','(p.id = app.catalog_product_for_item(i_1.id, (i_1.asin)::text))'),
    ('v','app.v_delivery_tasks','(asin_product.asin = i_1_1_1.asin)','(asin_product.id = app.catalog_product_for_item(i_1_1_1.id, (i_1_1_1.asin)::text))'),
    ('v','app.v_delivery_tasks','(p.asin = i_1_1_1.asin)','(p.id = app.catalog_product_for_item(i_1_1_1.id, (i_1_1_1.asin)::text))'),
    ('v','app.v_inventory_display','(asin_product.asin = raw.asin)','(asin_product.id = app.catalog_product_for_item(raw.id, (raw.asin)::text))'),
    ('v','app.v_deliverer_stock_workload_items','(catalog.asin = i.asin)','(catalog.id = app.catalog_product_for_item(i.id, (i.asin)::text))'),
    ('f','app.dashboard_expected_payout(app.items)','p.asin = item.asin','p.id = app.catalog_product_for_item(item.id, item.asin::text)'),
    ('f','app.dashboard_notice_payout(app.items,bigint)','p.asin = item.asin','p.id = app.catalog_product_for_item(item.id, item.asin::text)'),
    ('f','app.fill_spare_body_manufacturer()','ap.asin=i.asin','ap.id=app.catalog_product_for_item(i.id,i.asin::text)'),
    ('f','app.line_fixed_shipping_size(uuid)','p.asin=i.asin','p.id=app.catalog_product_for_item(i.id,i.asin::text)'),
    ('f','app.product_sale_summaries(uuid[])','i.asin=p.asin','p.id=app.catalog_product_for_item(i.id,i.asin::text)'),
    ('f','app.read_inventory_page(text,jsonb,integer,jsonb)','p.asin=i.asin','p.id=app.catalog_product_for_item(i.id,i.asin::text)'),
    ('f','app.read_resource_snapshot(text,jsonb,jsonb)','a.asin=i.asin','a.id=app.catalog_product_for_item(i.id,i.asin::text)'),
    ('f','app.read_resource_snapshot(text,jsonb,jsonb)','p.asin=i.asin','p.id=app.catalog_product_for_item(i.id,i.asin::text)'),
    ('f','app.yahoo_listing_shipping(uuid,text)','nullif(item.asin,'''')=p.asin','p.id=app.catalog_product_for_item(item.id,item.asin::text)'),
    ('f','app.import_amazon_fba_customer_returns(text,uuid,text,jsonb)','nullif(source_item.asin,'''')=p.asin','p.id=app.catalog_product_for_item(source_item.id,source_item.asin::text)')
  ) as t(kind, obj, old_text, new_text)
  loop
    if r.kind = 'v' then
      src := pg_get_viewdef(r.obj::regclass);
    else
      src := pg_get_functiondef(r.obj::regprocedure);
    end if;
    if strpos(src, r.old_text) = 0 then
      raise exception 'ASINの置き換え先が見つかりません: % / %', r.obj, r.old_text;
    end if;
    next_src := replace(src, r.old_text, r.new_text);
    if r.kind = 'v' then
      select coalesce(' with (' || array_to_string(reloptions, ', ') || ')', '') into opts from pg_class where oid = r.obj::regclass;
      execute format('create or replace view %s%s as %s', r.obj::regclass, opts, next_src);
    else
      execute next_src;
    end if;
  end loop;
end
$rewrite$;

-- 決まりを「管理者ごとにASINは1件」に変える。
alter table app.products drop constraint if exists products_asin_key;
drop index if exists app.products_asin_key;
create unique index if not exists products_owner_asin_key on app.products (owner_staff_id, asin);

notify pgrst, 'reload schema';
