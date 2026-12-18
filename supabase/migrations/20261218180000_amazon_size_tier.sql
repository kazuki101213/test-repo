-- 2026-12-18 ユーザー指示：「小物」をなくし、Amazonのサイズ区分（小型・標準・大型・特大型）で分ける。ブルーレイ・モニターはそのまま。
-- 箱の大きさ・重さは Amazon のカタログ（SP-API、amazon-category-refresh）で読む。区分の基準は Amazon の FBA 料金の資料（2024年4月1日からの配送代行手数料）：
--   小型：梱包の3辺が 25×18×2.0cm 以下、重さ 250g 以下
--   標準：45×35×20cm 以下、9kg 以下
--   大型：3辺の合計 200cm 未満、40kg 未満
--   特大型：それより大きいもの（3辺の合計 260cm・50kg を超えると FBA に送れない）

alter table app.products
  add column if not exists package_length_mm integer check (package_length_mm > 0),
  add column if not exists package_width_mm integer check (package_width_mm > 0),
  add column if not exists package_height_mm integer check (package_height_mm > 0),
  add column if not exists package_weight_g integer check (package_weight_g > 0),
  add column if not exists amazon_size_tier text check (amazon_size_tier in ('小型','標準','大型','特大型')),
  add column if not exists amazon_package_checked_at timestamptz;

create or replace function app.amazon_size_tier_of(p_length_mm integer, p_width_mm integer, p_height_mm integer, p_weight_g integer)
returns text language sql immutable set search_path to '' as $$
  select case
    when p_length_mm is null or p_width_mm is null or p_height_mm is null or p_weight_g is null then null
    when s[1] <= 250 and s[2] <= 180 and s[3] <= 20 and p_weight_g <= 250 then '小型'
    when s[1] <= 450 and s[2] <= 350 and s[3] <= 200 and p_weight_g <= 9000 then '標準'
    when s[1] + s[2] + s[3] < 2000 and p_weight_g < 40000 then '大型'
    else '特大型'
  end
  from (select array(select v from unnest(array[p_length_mm, p_width_mm, p_height_mm]) v order by v desc) s) x;
$$;

create or replace function app.set_product_amazon_size_tier()
returns trigger language plpgsql set search_path to '' as $$
begin
  new.amazon_size_tier := app.amazon_size_tier_of(new.package_length_mm, new.package_width_mm, new.package_height_mm, new.package_weight_g);
  return new;
end;
$$;

drop trigger if exists products_amazon_size_tier on app.products;
create trigger products_amazon_size_tier
  before insert or update of package_length_mm, package_width_mm, package_height_mm, package_weight_g, amazon_size_tier on app.products
  for each row execute function app.set_product_amazon_size_tier();

-- Amazon のカタログで読んだ梱包の大きさを保存する（読めなかったら前の値のまま、読んだ日だけ進める）。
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
  return found;
end;
$$;
revoke all on function app.save_amazon_package(uuid, integer, integer, integer, integer) from public, anon, authenticated;
grant execute on function app.save_amazon_package(uuid, integer, integer, integer, integer) to service_role;
revoke all on function app.amazon_size_tier_of(integer, integer, integer, integer) from public;
grant execute on function app.amazon_size_tier_of(integer, integer, integer, integer) to authenticated, service_role;

-- 大きさをまだ読んでいない商品（新しく足した商品も）を先に読む。
create or replace function app.amazon_category_refresh_targets(p_limit integer)
returns table(id uuid, asin text) language sql stable security definer set search_path to '' as $$
  select p.id, btrim(p.asin) from app.products p
   where p.is_active and coalesce(btrim(p.asin), '') ~ '^[A-Z0-9]{10}$'
     and (p.amazon_category_checked_at is null or p.amazon_category_checked_at < now() - interval '30 days' or p.amazon_package_checked_at is null)
   order by (p.amazon_package_checked_at is null) desc, p.amazon_category_checked_at nulls first, p.product_no
   limit greatest(1, least(p_limit, 100))
$$;

-- 作業ラインに Amazon の区分を足す（「その他」＝小物は過去の記録のために残し、選べないようにする）。
alter type app.work_stream add value if not exists '小型';
alter type app.work_stream add value if not exists '標準';
alter type app.work_stream add value if not exists '大型';
alter type app.work_stream add value if not exists '特大型';

-- Amazon返品の取り込みで、作業ラインが小物系なら商品リストの「小」と同じに扱う。
do $patch$
declare d text := pg_get_functiondef('app.import_amazon_fba_customer_returns'::regproc);
begin
  if position($$work_stream in ('その他','付属品')$$ in d) = 0 then raise exception 'import_amazon_fba_customer_returns の形が想定と違います'; end if;
  execute replace(d, $$work_stream in ('その他','付属品')$$, $$work_stream::text in ('その他','付属品','小型','標準','大型','特大型')$$);
end;
$patch$;
