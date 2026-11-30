-- 2026-11-30 ユーザー指示：Amazon商品リスト登録で、何番の品番で登録されるかを表示し、変えられるようにする。
-- ・preview_product_catalog_number：登録したら付く品番（決まりは assign_product_catalog_number と同じ）を、登録前に返す。
-- ・move_product_catalog_number：登録した商品の品番を指定の番号へ移す。間の商品は1つずつ詰める・ずらす（番号は通しのまま）。
create or replace function app.preview_product_catalog_number(p_owner uuid, p_model_no text, p_maker text)
returns integer
language plpgsql
stable
security definer
set search_path to 'pg_catalog', 'app'
as $function$
declare
  v_key text;
  v_last integer;
  v_max integer;
begin
  if auth.uid() is null or not exists (select 1 from app.staff where id = app.current_staff_id() and is_active) then
    raise exception 'ログインが必要です' using errcode = '42501';
  end if;
  if p_owner is null then
    raise exception '登録先の管理者を選んでください' using errcode = '22023';
  end if;
  select greatest(coalesce(max(product_no), 0), 0) into v_max from app.products where owner_staff_id = p_owner;
  if app.product_model_key(p_model_no) <> '' then
    select max(product_no) into v_last from app.products
     where owner_staff_id = p_owner and is_active
       and app.product_model_key(model_no) = app.product_model_key(p_model_no);
  end if;
  if v_last is null then
    v_key := app.product_maker_key(p_maker);
    if v_key <> '' then
      select max(product_no) into v_last from app.products
       where owner_staff_id = p_owner and app.product_maker_key(maker) = v_key;
    end if;
  end if;
  if v_last is null or v_last >= v_max then return v_max + 1; end if;
  return v_last + 1;
end;
$function$;
revoke all on function app.preview_product_catalog_number(uuid, text, text) from public, anon;
grant execute on function app.preview_product_catalog_number(uuid, text, text) to authenticated;

create or replace function app.move_product_catalog_number(p_product_id uuid, p_to integer)
returns integer
language plpgsql
security definer
set search_path to 'pg_catalog', 'app'
as $function$
declare
  v_owner uuid;
  v_from integer;
  v_max integer;
  v_to integer;
begin
  if auth.uid() is null or not exists (select 1 from app.staff where id = app.current_staff_id() and is_active) then
    raise exception 'ログインが必要です' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('app.products.product_no', 0));
  select owner_staff_id, product_no into v_owner, v_from from app.products where id = p_product_id for update;
  if not found or v_from is null then
    raise exception '商品が見つかりません' using errcode = 'P0002';
  end if;
  if not app.is_admin() and v_owner is distinct from app.current_staff_id() then
    raise exception 'この商品の品番は変えられません' using errcode = '42501';
  end if;
  if p_to is null or p_to < 1 then
    raise exception '品番は1以上で入れてください' using errcode = '22023';
  end if;
  select max(product_no) into v_max from app.products where owner_staff_id = v_owner;
  v_to := least(p_to, v_max);
  if v_to = v_from then return v_from; end if;
  -- いったん外へ出してから、間の番号を詰める・ずらす（同じ番号が一時的にも重ならないように）。
  update app.products set product_no = 2000000000 where id = p_product_id;
  if v_to < v_from then
    update app.products set product_no = product_no + 1000000001
     where owner_staff_id = v_owner and product_no >= v_to and product_no < v_from;
  else
    update app.products set product_no = product_no + 999999999
     where owner_staff_id = v_owner and product_no > v_from and product_no <= v_to;
  end if;
  update app.products set product_no = product_no - 1000000000
   where owner_staff_id = v_owner and product_no >= 1000000000 and product_no < 2000000000;
  update app.products set product_no = v_to where id = p_product_id;
  update app.marketplace_purchase_drafts d
     set product_no = p.product_no
    from app.products p
   where p.id = d.product_id and p.owner_staff_id = v_owner and d.product_no is distinct from p.product_no;
  return v_to;
end;
$function$;
revoke all on function app.move_product_catalog_number(uuid, integer) from public, anon;
grant execute on function app.move_product_catalog_number(uuid, integer) to authenticated;
