-- 2026-12-18 ユーザー指示：作業ラインの「小物」をなくし、Amazonのサイズ区分（小型・標準・大型・特大型）にする。
-- 商品リストのサイズ区分が「小」の商品は、Amazon の区分を作業ラインにする（大きさがまだ読めていなければ未判定）。
-- 請求単価：新しい4区分は、これまでの小物（その他）と同じ通常単価のまま（prepare_delivery_invoice の「それ以外」）。

create or replace function app.product_work_stream(p_work_stream app.work_stream, p_shipping_category text, p_size_tier text)
returns app.work_stream language sql immutable set search_path to '' as $$
  select coalesce(p_work_stream, case p_shipping_category
    when 'ブ' then 'ブルーレイ'::app.work_stream
    when 'モ' then 'テレビ'::app.work_stream
    when '小' then p_size_tier::app.work_stream
  end);
$$;

create or replace function app.purchase_draft_work_stream(p_product_id uuid, p_title text)
returns app.work_stream language sql stable security definer set search_path to '' as $$
  select case
    when p_product_id is not null then (select app.product_work_stream(p.work_stream, p.shipping_category, p.amazon_size_tier) from app.products p where p.id = p_product_id)
    when app.purchase_draft_is_recorder(null, p_title) then 'ブルーレイ'::app.work_stream
  end;
$$;

create or replace function app.products_refresh_draft_work_stream()
returns trigger language plpgsql security definer set search_path to '' as $$
declare v app.work_stream := app.product_work_stream(new.work_stream, new.shipping_category, new.amazon_size_tier);
begin
  update app.marketplace_purchase_drafts d
     set work_stream = v
   where d.product_id = new.id and d.state = 'draft'
     and d.work_stream is distinct from v;
  return null;
end;
$$;

drop trigger if exists products_refresh_draft_work_stream on app.products;
create trigger products_refresh_draft_work_stream
  -- 区分は梱包の大きさから BEFORE トリガーで決まるため、大きさの列の更新でも動かす（Codex指摘）。
  after update of shipping_category, work_stream, amazon_size_tier, package_length_mm, package_width_mm, package_height_mm, package_weight_g on app.products
  for each row when (old.shipping_category is distinct from new.shipping_category or old.work_stream is distinct from new.work_stream
    or old.amazon_size_tier is distinct from new.amazon_size_tier)
  execute function app.products_refresh_draft_work_stream();

revoke all on function app.product_work_stream(app.work_stream, text, text) from public;
grant execute on function app.product_work_stream(app.work_stream, text, text) to authenticated, service_role;
revoke all on function app.purchase_draft_work_stream(uuid, text) from public;
grant execute on function app.purchase_draft_work_stream(uuid, text) to authenticated, service_role;
revoke all on function app.products_refresh_draft_work_stream() from public;

-- 今の仕入れリストの行を決め直す。
update app.marketplace_purchase_drafts d
   set work_stream = app.purchase_draft_work_stream(d.product_id, d.title)
 where d.state = 'draft' and d.work_stream is distinct from app.purchase_draft_work_stream(d.product_id, d.title);

-- 在庫の「その他（小物）」も、商品リストの区分が分かるものは Amazon の区分に直す（請求単価は同じ通常単価）。
create or replace function app.items_size_tier_from_product()
returns integer language plpgsql security definer set search_path to '' as $$
declare n integer;
begin
  update app.items i set work_stream = p.amazon_size_tier::app.work_stream
    from app.products p
   where p.id = i.product_id and i.work_stream = 'その他' and not i.is_accessory
     and p.shipping_category = '小' and p.work_stream is null and p.amazon_size_tier is not null;
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke all on function app.items_size_tier_from_product() from public, anon, authenticated;
grant execute on function app.items_size_tier_from_product() to service_role;
select app.items_size_tier_from_product();
