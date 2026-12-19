-- 2026-12-19 ユーザー指示：Amazonの出品に電池の数・重量の入力が要るかを、商品リストに登録するときと、週1回のカテゴリの見直しのときに確かめる。
-- どちらも Edge関数 amazon-category-refresh が読む。要る商品は、納品アプリの出品の確認画面に最初から入力欄を出す。
alter table app.products
  add column if not exists amazon_battery_needed boolean,
  add column if not exists amazon_battery_checked_at timestamptz;
comment on column app.products.amazon_battery_needed is 'true＝Amazonのカタログに電池の数か重量が無く、出品のときに入力が要る（電池が必須のリチウム電池の商品）。null＝まだ確かめていない・読めない。';

create or replace function app.save_amazon_battery(p_product uuid, p_needed boolean)
returns boolean language plpgsql security definer set search_path to '' as $$
begin
  update app.products set amazon_battery_needed = coalesce(p_needed, amazon_battery_needed), amazon_battery_checked_at = now() where id = p_product;
  return found;
end;
$$;
revoke all on function app.save_amazon_battery(uuid, boolean) from public, anon, authenticated;
grant execute on function app.save_amazon_battery(uuid, boolean) to service_role;

-- 週1回の対象に「電池をまだ確かめていない商品」を足す（最初の1回だけ）。
create or replace function app.amazon_category_refresh_targets(p_limit integer)
returns table(id uuid, asin text) language sql stable security definer set search_path to '' as $$
  select t.id, t.asin from (
    select l.id, l.asin, 0 pri, false checked, l.requested_at at, 0::bigint no, true battery from app.amazon_size_lookups l
     where l.checked_at is null and l.requested_at > now() - interval '5 minutes'
    union all
    select p.id, btrim(p.asin), 1, p.amazon_package_checked_at is not null, p.amazon_category_checked_at, p.product_no::bigint, p.amazon_battery_checked_at is not null from app.products p
     where p.is_active and coalesce(btrim(p.asin), '') ~ '^[A-Z0-9]{10}$'
       and (p.amazon_category_checked_at is null or p.amazon_category_checked_at < now() - interval '6 days 12 hours' or p.amazon_package_checked_at is null or p.amazon_battery_checked_at is null)
  ) t
  order by t.pri, t.checked, t.battery, t.at nulls first, t.no
  limit greatest(1, least(p_limit, 100))
$$;

-- ASIN が変わったら、前の商品の大きさと電池の結果を残さない
create or replace function app.reset_product_amazon_package()
returns trigger language plpgsql set search_path to '' as $$
begin
  new.package_length_mm := null; new.package_width_mm := null; new.package_height_mm := null; new.package_weight_g := null;
  new.amazon_size_tier := null; new.amazon_package_checked_at := null;
  new.amazon_battery_needed := null; new.amazon_battery_checked_at := null;
  return new;
end;
$$;

-- 出品の確認画面で使う：入力が要るかと、前に入れた値。有効な担当者だけ（商品リストを読めない納品担当者も使う）。
create or replace function app.amazon_battery_status(p_asin text)
returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object(
    'needed', exists (select 1 from app.products p where p.is_active and btrim(p.asin) = btrim(p_asin) and p.amazon_battery_needed),
    'count', d.battery_count, 'weightGrams', d.battery_weight_g)
  from (select 1) one left join app.amazon_battery_declarations d on d.asin = btrim(p_asin)
  where exists (select 1 from app.staff s where s.id = app.current_staff_id() and s.is_active);
$$;
revoke all on function app.amazon_battery_status(text) from public, anon;
grant execute on function app.amazon_battery_status(text) to authenticated;
