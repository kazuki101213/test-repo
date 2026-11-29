-- 2026-11-30 ユーザー指定
-- 1) 同じASINの通り（付属品・状態違い）にも、色と回転を持たせる（色違いの商品と同じ入れ方にするため）。
alter table app.product_options add column if not exists color text;
alter table app.product_options add column if not exists turnover app.turnover_class;

-- 2) 商品リストの削除は、本当に消す。在庫・仕入れの記録とつながっている商品は消さない（つながりが消えるため）。
--    消した商品のASINは、拡張機能から登録し直せる。
create or replace function app.delete_catalog_products(p_ids uuid[])
returns table(id uuid, deleted boolean, reason text)
language plpgsql security definer set search_path to ''
as $$
begin
  if app."current_role"() is distinct from 'admin'::app.staff_role and app."current_role"() is distinct from 'purchaser'::app.staff_role then
    raise exception '商品リストを削除できる権限がありません。';
  end if;
  return query
  with targets as (
    select p.id, exists (select 1 from app.items i where i.product_id = p.id) as has_items
    from app.products p where p.id = any(p_ids)
  ), removed as (
    delete from app.products p using targets t where p.id = t.id and not t.has_items returning p.id
  )
  select t.id, (r.id is not null), case when t.has_items then '在庫とつながっているため削除できません' end
  from targets t left join removed r on r.id = t.id;
end;
$$;
revoke all on function app.delete_catalog_products(uuid[]) from public, anon;
grant execute on function app.delete_catalog_products(uuid[]) to authenticated;
