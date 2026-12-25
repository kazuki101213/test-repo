-- 2026-12-25 ユーザー指示：メルカリShopsで買った品の「↗」は、誰でも見られる商品ページ（jp.mercari.com/shops/product/<商品番号>）を開く。
-- 仕入れでは注文番号しか分からないので、拡張機能が注文画面で商品番号を読んでここに保存する（注文画面のURLは取引の作業用にそのまま）。
create table app.shops_order_products (
  order_id text primary key check (order_id ~ '^[A-Za-z0-9]{16,40}$'),
  product_id text check (product_id ~ '^[A-Za-z0-9]{10,40}$'),
  attempts integer not null default 0,
  checked_at timestamptz not null default now()
);
alter table app.shops_order_products enable row level security;
revoke all on app.shops_order_products from public, anon, authenticated;
grant select on app.shops_order_products to authenticated;
create policy shops_order_products_read on app.shops_order_products for select to authenticated
  using (exists (select 1 from app.staff s where s.id = app.current_staff_id() and s.is_active));

-- 拡張機能（管理者で認証）：そのアカウントで買ったShopsの注文のうち、商品番号がまだ無いもの（1回5件、読めなければ1時間あけて3回まで）。
create function app.shops_product_targets(p_account text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (auth.uid() is not null and app.is_admin()) then raise exception '管理者認証が必要です'; end if;
  return coalesce((select jsonb_agg(t.id) from (
    select x.id from (
      select i.marketplace_item_id as id from app.items i
        where i.marketplace = 'メルカリ' and i.purchase_account_id = p_account
      union
      select a.marketplace_item_id from app.spare_accessories a
        where a.marketplace = 'メルカリ' and a.purchase_account_id = p_account
    ) x
    left join app.shops_order_products o on o.order_id = x.id
    where x.id ~ '^[A-Za-z0-9]{16,40}$' and x.id !~ '^m[0-9]+$'
      and o.product_id is null
      and (o.order_id is null or (o.attempts < 3 and o.checked_at < now() - interval '1 hour'))
    order by o.checked_at nulls first, x.id
    limit 5) t), '[]'::jsonb);
end $$;

create function app.save_shops_product(p_order text, p_product text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not (auth.uid() is not null and app.is_admin()) then raise exception '管理者認証が必要です'; end if;
  if p_order !~ '^[A-Za-z0-9]{16,40}$' or (p_product is not null and p_product !~ '^[A-Za-z0-9]{10,40}$') then
    raise exception 'Shopsの注文番号・商品番号の形が違います';
  end if;
  insert into app.shops_order_products(order_id, product_id, attempts, checked_at)
    values (p_order, p_product, 1, now())
  on conflict (order_id) do update
    set product_id = coalesce(excluded.product_id, app.shops_order_products.product_id),
        attempts = app.shops_order_products.attempts + 1, checked_at = now();
end $$;

revoke all on function app.shops_product_targets(text), app.save_shops_product(text, text) from public, anon;
grant execute on function app.shops_product_targets(text), app.save_shops_product(text, text) to authenticated;
notify pgrst, 'reload schema';
