-- 2026-12-19 ユーザー指示：出品に要る電池の数・重量は、商品リストに登録するときに自動で決めて入力項目に入れる。納品担当者にはなるべく入力させない。
-- 決めるのは Edge関数 amazon-category-refresh（カタログに無い値はGeminiの推定）。値は app.amazon_battery_declarations（ASINごと）。declared_by が空＝自動の値。
alter table app.amazon_size_lookups add column if not exists battery_needed boolean;

create or replace function app.save_amazon_battery(p_product uuid, p_needed boolean)
returns boolean language plpgsql security definer set search_path to '' as $$
begin
  update app.products set amazon_battery_needed = coalesce(p_needed, amazon_battery_needed), amazon_battery_checked_at = now() where id = p_product;
  -- 商品リストに無い id は、登録前の調べもの
  if not found then update app.amazon_size_lookups set battery_needed = p_needed where id = p_product; end if;
  return found;
end;
$$;

-- 自動で決められなかった商品（要るのに値が無い）は、1日1回までもう一度決める
create or replace function app.amazon_category_refresh_targets(p_limit integer)
returns table(id uuid, asin text) language sql stable security definer set search_path to '' as $$
  select t.id, t.asin from (
    select l.id, l.asin, 0 pri, false checked, l.requested_at at, 0::bigint no, true battery from app.amazon_size_lookups l
     where l.checked_at is null and l.requested_at > now() - interval '5 minutes'
    union all
    select p.id, btrim(p.asin), 1, p.amazon_package_checked_at is not null, p.amazon_category_checked_at, p.product_no::bigint, p.amazon_battery_checked_at is not null from app.products p
     where p.is_active and coalesce(btrim(p.asin), '') ~ '^[A-Z0-9]{10}$'
       and (p.amazon_category_checked_at is null or p.amazon_category_checked_at < now() - interval '6 days 12 hours' or p.amazon_package_checked_at is null or p.amazon_battery_checked_at is null
            or (p.amazon_battery_needed and p.amazon_battery_checked_at < now() - interval '20 hours' and not exists (select 1 from app.amazon_battery_declarations d where d.asin = btrim(p.asin))))
  ) t
  order by t.pri, t.checked, t.battery, t.at nulls first, t.no
  limit greatest(1, least(p_limit, 100))
$$;

-- 登録前の画面へ、箱の大きさと一緒に電池の値も返す（要る商品のときだけ battery が付く）
create or replace function app.amazon_battery_part(p_asin text, p_needed boolean)
returns jsonb language sql stable security definer set search_path to '' as $$
  select case when p_needed then jsonb_build_object('battery', (
    select jsonb_build_object('count', d.battery_count, 'weightGrams', d.battery_weight_g, 'auto', d.declared_by is null)
      from (select 1) one left join app.amazon_battery_declarations d on d.asin = p_asin)) else '{}'::jsonb end
$$;
revoke all on function app.amazon_battery_part(text, boolean) from public, anon, authenticated;

do $$
declare def text := pg_get_functiondef('app.amazon_size_lookup(text)'::regprocedure);
        a text := '''weightG'', p.package_weight_g));'; b text := '''weightG'', l.weight_g) end);'; c text := 'weight_g = null' || chr(10);
begin
  if position('amazon_battery_part' in def) > 0 then return; end if;
  if position(a in def) = 0 or position(b in def) = 0 or position(c in def) = 0 then raise exception 'amazon_size_lookup changed'; end if;
  def := replace(def, a, '''weightG'', p.package_weight_g)) || app.amazon_battery_part(p_asin, p.amazon_battery_needed);');
  def := replace(def, b, '''weightG'', l.weight_g) end) || app.amazon_battery_part(p_asin, l.battery_needed);');
  def := replace(def, c, 'weight_g = null, battery_needed = null' || chr(10));
  execute def;
end $$;

-- 登録画面で直した値を残す（商品リストを登録できる人だけ）
create or replace function app.set_amazon_battery(p_asin text, p_count integer, p_weight_g numeric)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if coalesce(app."current_role"()::text, '') not in ('admin', 'purchaser') then
    raise exception '商品リストを登録できるアカウントでログインしてください。' using errcode = '42501';
  end if;
  if p_asin is null or p_asin !~ '^[A-Z0-9]{10}$' or p_count is null or p_count not between 1 and 100 or p_weight_g is null or p_weight_g < 0.01 or p_weight_g > 10000 then
    raise exception '電池の数と重量を確認してください。' using errcode = '22023';
  end if;
  insert into app.amazon_battery_declarations as d (asin, battery_count, battery_weight_g, declared_by) values (p_asin, p_count, p_weight_g, auth.uid())
  on conflict (asin) do update set battery_count = excluded.battery_count, battery_weight_g = excluded.battery_weight_g, declared_by = excluded.declared_by, updated_at = now();
end;
$$;
revoke all on function app.set_amazon_battery(text, integer, numeric) from public, anon;
grant execute on function app.set_amazon_battery(text, integer, numeric) to authenticated;
