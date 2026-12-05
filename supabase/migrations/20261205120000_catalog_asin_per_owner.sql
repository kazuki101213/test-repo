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
-- 内部だけで使う（ほかの関数の中から、関数の持ち主の権限で呼ぶ）。
revoke all on function app.catalog_owner_for_staff(uuid) from authenticated;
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

-- ASINで商品を探していた所に「同じASINの商品が2件以上あるときは、上の決め方で選んだ1件だけ」を足す
-- （同じASINの商品が2件あっても、行が増えたりエラーになったりしない。1件だけのASINは今までどおりの速さ）。
do $rewrite$
declare
  r record;
  src text;
  next_src text;
  opts text;
begin
  for r in select * from (values
    ('v','app.v_items','(p.asin = i.asin)','p','i'),
    ('v','app.v_delivery_catalog','(asin_product.asin = i_1.asin)','asin_product','i_1'),
    ('v','app.v_delivery_catalog','(p.asin = i_1.asin)','p','i_1'),
    ('v','app.v_delivery_tasks','(asin_product.asin = i_1_1_1.asin)','asin_product','i_1_1_1'),
    ('v','app.v_delivery_tasks','(p.asin = i_1_1_1.asin)','p','i_1_1_1'),
    ('v','app.v_inventory_display','(asin_product.asin = raw.asin)','asin_product','raw'),
    ('v','app.v_deliverer_stock_workload_items','(catalog.asin = i.asin)','catalog','i'),
    ('f','app.dashboard_expected_payout(app.items)','p.asin = item.asin','p','item'),
    ('f','app.dashboard_notice_payout(app.items,bigint)','p.asin = item.asin','p','item'),
    ('f','app.fill_spare_body_manufacturer()','ap.asin=i.asin','ap','i'),
    ('f','app.line_fixed_shipping_size(uuid)','p.asin=i.asin','p','i'),
    ('f','app.product_sale_summaries(uuid[])','i.asin=p.asin','p','i'),
    ('f','app.read_inventory_page(text,jsonb,integer,jsonb)','p.asin=i.asin','p','i'),
    ('f','app.read_resource_snapshot(text,jsonb,jsonb)','a.asin=i.asin','a','i'),
    ('f','app.read_resource_snapshot(text,jsonb,jsonb)','p.asin=i.asin','p','i'),
    ('f','app.yahoo_listing_shipping(uuid,text)','nullif(item.asin,'''')=p.asin','p','item'),
    ('f','app.import_amazon_fba_customer_returns(text,uuid,text,jsonb)','nullif(source_item.asin,'''')=p.asin','p','source_item')
  ) as t(kind, obj, old_text, pa, ia)
  loop
    if r.kind = 'v' then
      src := pg_get_viewdef(r.obj::regclass);
    else
      src := pg_get_functiondef(r.obj::regprocedure);
    end if;
    if strpos(src, r.old_text) = 0 then
      raise exception 'ASINの置き換え先が見つかりません: % / %', r.obj, r.old_text;
    end if;
    next_src := replace(src, r.old_text, format(
      '(%1$s AND ((NOT (EXISTS ( SELECT 1 FROM app.products dup WHERE ((dup.asin = %2$s.asin) AND (dup.id <> %2$s.id))))) OR (%2$s.id = app.catalog_product_for_item(%3$s.id, (%3$s.asin)::text))))',
      r.old_text, r.pa, r.ia));
    if r.kind = 'v' then
      select coalesce(' with (' || array_to_string(reloptions, ', ') || ')', '') into opts from pg_class where oid = r.obj::regclass;
      execute format('create or replace view %s%s as %s', r.obj::regclass, opts, next_src);
    else
      execute next_src;
    end if;
  end loop;
end
$rewrite$;

-- 同じASINの商品をほかの管理者が後から登録したとき、その管理者の仕入れの在庫を新しい商品に付け替える
-- （在庫は仕入担当者の管理者の商品につなぐ、のユーザー決定に合わせる）。商品が付いていない在庫は今までどおり変えない。
create or replace function app.relink_items_to_owner_product()
returns trigger language plpgsql security definer set search_path to '' as $function$
begin
  if new.asin is null or not new.is_active then
    return new;
  end if;
  update app.items i
     set product_id = new.id
   where i.asin = new.asin
     and i.product_id is not null
     and i.product_id <> new.id
     and app.catalog_owner_for_staff(i.purchaser_id) = new.owner_staff_id
     and exists (select 1 from app.products other
                  where other.id = i.product_id and other.asin = new.asin and other.owner_staff_id <> new.owner_staff_id);
  return new;
end;
$function$;
revoke all on function app.relink_items_to_owner_product() from public, anon, authenticated;
drop trigger if exists products_relink_owner_items on app.products;
create trigger products_relink_owner_items
after insert on app.products
for each row execute function app.relink_items_to_owner_product();

-- 決まりを「管理者ごとにASINは1件」に変える。
alter table app.products drop constraint if exists products_asin_key;
drop index if exists app.products_asin_key;
create unique index if not exists products_owner_asin_key on app.products (owner_staff_id, asin);
-- ASINだけで探す所（上の dup の確認など）のための索引。
create index if not exists products_asin_idx on app.products (asin);

notify pgrst, 'reload schema';
