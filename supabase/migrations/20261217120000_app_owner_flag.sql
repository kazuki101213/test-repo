-- 3アプリ化 第3段階（2026-12-17）：「長部（AA）だけ」「名前が長部一輝なら」の決め打ちを、
-- 担当者の表の「このアプリの持ち主」の印（is_owner）に置き換える。
-- 長部のアプリでは AA に印を付けるので、動きは今までと同じ。お二人のアプリでは本人に印を付ける。
-- 持ち主は1つのアプリに1人だけ。

alter table app.staff add column if not exists is_owner boolean not null default false;
create unique index if not exists staff_single_owner on app.staff ((true)) where is_owner;
comment on column app.staff.is_owner is 'このアプリの持ち主（長部のアプリは長部、お二人のアプリは本人）。1人だけ。';

-- 長部のアプリ：AA の担当者がいれば持ち主にする（お二人のアプリには AA の行が無いので何も起きない）。
update app.staff set is_owner = true
 where code = 'AA' and not exists (select 1 from app.staff where is_owner);

-- 持ち主の担当者ID（いなければ null）
create or replace function app.owner_staff_id()
returns uuid language sql stable security definer set search_path to ''
as $$ select s.id from app.staff s where s.is_owner limit 1 $$;
revoke all on function app.owner_staff_id() from public, anon;
grant execute on function app.owner_staff_id() to authenticated, service_role;

create or replace function app.catalog_owner_for_staff(p_staff uuid)
returns uuid language sql stable security definer set search_path to ''
as $function$
  select coalesce(
    (select s.id from app.staff s where s.id = p_staff and s.role = 'admin' and s.is_active),
    app.owner_staff_id());
$function$;

create or replace function app.default_spare_purchaser()
returns trigger language plpgsql set search_path to ''
as $function$
begin
  new.purchaser_id := coalesce(new.purchaser_id, app.current_staff_id(), app.owner_staff_id());
  return new;
end $function$;

-- 前は「名前が長部一輝の管理者」。今は「持ち主の印がある管理者」。
create or replace function app.is_delivery_master()
returns boolean language sql stable security definer set search_path to ''
as $function$
  select auth.uid() is not null and exists (
    select 1 from app.profiles p join app.staff s on s.id = p.staff_id
    where p.user_id = auth.uid() and s.is_owner and s.is_active and s.role = 'admin'
  );
$function$;

create or replace function app.is_outsourced_manager()
returns boolean language sql stable security definer set search_path to ''
as $function$
  select exists(select 1 from app.profiles p join app.staff s on s.id = p.staff_id
                where p.user_id = auth.uid() and s.is_active and s.is_owner);
$function$;

create or replace function app.my_catalog_owner()
returns uuid language sql stable security definer set search_path to ''
as $function$
  select case when app.is_admin() then app.current_staff_id() else app.owner_staff_id() end;
$function$;

create or replace function app.set_product_catalog_owner()
returns trigger language plpgsql set search_path to 'pg_catalog', 'app'
as $function$
begin
  if tg_op = 'UPDATE' then
    if new.owner_staff_id is distinct from old.owner_staff_id and auth.uid() is not null then
      raise exception '商品リストの管理者は変更できません。' using errcode = '42501';
    end if;
    return new;
  end if;

  if new.owner_staff_id is not null and auth.uid() is not null then
    raise exception '商品リストの管理者は自動で設定されます。' using errcode = '42501';
  end if;
  if new.owner_staff_id is null then
    if app.is_admin() then
      new.owner_staff_id := app.current_staff_id();
    else
      -- Existing imports and staff registration can continue without an owner field.
      new.owner_staff_id := app.owner_staff_id();
    end if;
  end if;
  return new;
end;
$function$;

-- 予備の発送：「AA の担当者だけ」を「持ち主だけ」に。関数が長いので、その1か所だけを書き換える。
do $do$
declare
  f regprocedure;
  def text;
  n int := 0;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace s on s.oid = p.pronamespace
            where s.nspname = 'app' and p.proname = 'send_spare_shipping' loop
    def := pg_get_functiondef(f);
    -- 置き換える場所がちょうど1か所であることを確かめる（0か所・2か所以上なら止める）
    if (length(def) - length(replace(def, 'code=''AA'' and is_active', ''))) / length('code=''AA'' and is_active') <> 1 then
      raise exception '予備の発送の関数で、置き換える場所がちょうど1か所ではありません：%', f;
    end if;
    execute replace(def, 'code=''AA'' and is_active', 'is_owner and is_active');
    n := n + 1;
  end loop;
  if n = 0 then raise exception '予備の発送の関数がありません'; end if;
end $do$;
