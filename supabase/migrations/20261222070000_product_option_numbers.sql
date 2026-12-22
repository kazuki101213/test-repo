-- 2026-12-22 ユーザー指示：付属品・状態の通り（product_options）にも、商品と重ならない品番を付ける。
-- 品番は管理者ごとの通し番号で、商品と通りは同じ並びの番号を使う（品番は絶対に重ねない）。
-- 番号をずらす仕組み（追加・移動・管理アプリでの番号変更・メーカー変更での並べ替え）はすべて通りも一緒にずらす。
-- 重なりは、取引の最後（コミット時）に必ず確かめる。

alter table app.product_options add column if not exists product_no integer;
create index if not exists product_options_product_no_idx on app.product_options (product_no);

-- 管理者の今の一番大きい番号（商品と通りの両方）。
create or replace function app.catalog_max_number(p_owner uuid)
returns integer language sql stable security definer set search_path to '' as $$
  select greatest(
    coalesce((select max(product_no) from app.products where owner_staff_id = p_owner and product_no < 1000000000), 0),
    coalesce((select max(o.product_no) from app.product_options o join app.products p on p.id = o.product_id
               where p.owner_staff_id = p_owner and o.product_no < 1000000000), 0));
$$;

-- 同じ型番の商品と、その通りのうち一番大きい番号（無ければ null）。
create or replace function app.catalog_model_last_number(p_owner uuid, p_model_no text)
returns integer language sql stable security definer set search_path to '' as $$
  select nullif(greatest(
    coalesce((select max(product_no) from app.products
               where owner_staff_id = p_owner and is_active
                 and app.product_model_key(model_no) = app.product_model_key(p_model_no)), 0),
    coalesce((select max(o.product_no) from app.product_options o join app.products p on p.id = o.product_id
               where p.owner_staff_id = p_owner and p.is_active and o.is_active
                 and app.product_model_key(p.model_no) = app.product_model_key(p_model_no)), 0)), 0);
$$;

-- 番号の範囲 [p_lo, p_hi] に p_add を足す（商品と通りの両方）。番号を動かす仕組みだけが使う。
create or replace function app.catalog_numbers_add(p_owner uuid, p_lo integer, p_hi integer, p_add integer)
returns void language plpgsql security definer set search_path to '' as $$
declare
  v_prev text := coalesce(current_setting('app.renumbering', true), '');
begin
  perform set_config('app.renumbering', 'on', true);
  update app.products set product_no = product_no + p_add
   where owner_staff_id = p_owner and product_no between p_lo and p_hi;
  update app.product_options o set product_no = o.product_no + p_add
    from app.products p
   where p.id = o.product_id and p.owner_staff_id = p_owner and o.product_no between p_lo and p_hi;
  -- 合図は使い終わったら元に戻す（同じ取引の後の書き換えで番号を変えさせない）。
  perform set_config('app.renumbering', v_prev, true);
end $$;
revoke all on function app.catalog_numbers_add(uuid, integer, integer, integer) from public;
revoke all on function app.catalog_max_number(uuid) from public;
revoke all on function app.catalog_model_last_number(uuid, text) from public;

-- p_from 以降の番号を p_by ずらす（商品と通りの両方）。
create or replace function app.shift_product_numbers(p_owner uuid, p_from integer, p_by integer)
returns void language plpgsql security definer set search_path to 'pg_catalog', 'app' as $$
begin
  perform app.catalog_numbers_add(p_owner, p_from, 999999999, 1000000000 + p_by);
  perform app.catalog_numbers_add(p_owner, 1000000000, 1999999998, -1000000000);
  update app.marketplace_purchase_drafts d
     set product_no = p.product_no
    from app.products p
   where p.id = d.product_id
     and p.owner_staff_id = p_owner
     and d.product_no is distinct from p.product_no;
end $$;

-- 新しい商品の番号：同じ型番（無ければ同じメーカー）の最後の次。通りの番号も数える。
create or replace function app.assign_product_catalog_number()
returns trigger language plpgsql security definer set search_path to 'pg_catalog', 'app' as $$
declare
  v_key text;
  v_last integer;
  v_max integer;
begin
  if tg_level = 'STATEMENT' then
    perform pg_advisory_xact_lock(hashtextextended('app.products.product_no', 0));
    return null;
  end if;

  if new.owner_staff_id is null then
    raise exception '商品リストの管理者が決まっていません。' using errcode = '23502';
  end if;

  new.variant_no := 1;
  v_max := app.catalog_max_number(new.owner_staff_id);

  if app.product_model_key(new.model_no) <> '' then
    v_last := app.catalog_model_last_number(new.owner_staff_id, new.model_no);
  end if;
  if v_last is null then
    v_key := app.product_maker_key(new.maker);
    if v_key <> '' then
      select max(product_no) into v_last from app.products
       where owner_staff_id = new.owner_staff_id and app.product_maker_key(maker) = v_key;
    end if;
  end if;

  if v_last is null or v_last >= v_max then
    new.product_no := v_max + 1;
    return new;
  end if;

  perform app.shift_product_numbers(new.owner_staff_id, v_last + 1, 1);
  new.product_no := v_last + 1;
  return new;
end $$;

create or replace function app.preview_product_catalog_number(p_owner uuid, p_model_no text, p_maker text)
returns integer language plpgsql stable security definer set search_path to 'pg_catalog', 'app' as $$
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
  v_max := app.catalog_max_number(p_owner);
  if app.product_model_key(p_model_no) <> '' then
    v_last := app.catalog_model_last_number(p_owner, p_model_no);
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
end $$;

-- 通りの番号：その商品と同じ型番の最後の番号の次（無ければその商品と通りの最後の次）。
create or replace function app.next_option_catalog_number(p_product app.products)
returns integer language plpgsql stable security definer set search_path to '' as $$
declare
  v_last integer;
begin
  if app.product_model_key(p_product.model_no) <> '' then
    v_last := app.catalog_model_last_number(p_product.owner_staff_id, p_product.model_no);
  end if;
  return greatest(coalesce(v_last, 0), p_product.product_no,
    coalesce((select max(product_no) from app.product_options where product_id = p_product.id and product_no < 1000000000), 0));
end $$;
revoke all on function app.next_option_catalog_number(app.products) from public;

create or replace function app.assign_product_option_number()
returns trigger language plpgsql security definer set search_path to 'pg_catalog', 'app' as $$
declare
  v_product app.products%rowtype;
  v_last integer;
  v_max integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('app.products.product_no', 0));
  select * into v_product from app.products where id = new.product_id;
  if v_product.id is null or v_product.product_no is null then
    raise exception '商品が見つかりません。' using errcode = '23503';
  end if;
  new.label := btrim(new.label);
  if lower(coalesce(btrim(v_product.variant_label), '')) = lower(new.label) then
    raise exception '%で登録済みです。', v_product.product_no using errcode = '23505';
  end if;
  if tg_op = 'INSERT' then
    new.variant_no := app.next_product_variant_no(v_product.owner_staff_id, v_product.product_no);
    -- 2026-12-22 通りにも重ならない品番を付ける（同じ型番の最後の次。後ろの番号は1つずつずれる）。
    v_max := app.catalog_max_number(v_product.owner_staff_id);
    v_last := app.next_option_catalog_number(v_product);
    if v_last >= v_max then
      new.product_no := v_max + 1;
    else
      perform app.shift_product_numbers(v_product.owner_staff_id, v_last + 1, 1);
      new.product_no := v_last + 1;
    end if;
  else
    new.variant_no := old.variant_no;
    new.product_id := old.product_id;
    -- 番号は番号を動かす仕組み（catalog_numbers_add・通りの番号の移動）からだけ変えられる。
    if new.product_no is distinct from old.product_no and coalesce(current_setting('app.renumbering', true), '') <> 'on' then
      new.product_no := old.product_no;
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;

-- 追加する通りに付く品番（登録前に画面に出す）。
create or replace function app.preview_product_option_number(p_product_id uuid)
returns integer language plpgsql stable security definer set search_path to 'pg_catalog', 'app' as $$
declare
  v_product app.products%rowtype;
  v_last integer;
  v_max integer;
begin
  if auth.uid() is null or not exists (select 1 from app.staff where id = app.current_staff_id() and is_active) then
    raise exception 'ログインが必要です' using errcode = '42501';
  end if;
  select * into v_product from app.products where id = p_product_id;
  if v_product.id is null or v_product.product_no is null then
    raise exception '商品が見つかりません' using errcode = 'P0002';
  end if;
  v_max := app.catalog_max_number(v_product.owner_staff_id);
  v_last := app.next_option_catalog_number(v_product);
  if v_last >= v_max then return v_max + 1; end if;
  return v_last + 1;
end $$;
revoke all on function app.preview_product_option_number(uuid) from public;
grant execute on function app.preview_product_option_number(uuid) to authenticated;

-- 商品か通りの品番を指定の番号へ移す（間の番号は1つずつずれる。商品と通りの両方）。
create or replace function app.move_catalog_entry(p_kind text, p_id uuid, p_to integer)
returns integer language plpgsql security definer set search_path to 'pg_catalog', 'app' as $$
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
  if p_kind = 'product' then
    select owner_staff_id, product_no into v_owner, v_from from app.products where id = p_id for update;
  elsif p_kind = 'option' then
    select p.owner_staff_id, o.product_no into v_owner, v_from
      from app.product_options o join app.products p on p.id = o.product_id where o.id = p_id for update of o;
  else
    raise exception '品番を変える対象が分かりません' using errcode = '22023';
  end if;
  if v_owner is null or v_from is null then
    raise exception '商品が見つかりません' using errcode = 'P0002';
  end if;
  if not app.is_admin() and v_owner is distinct from app.current_staff_id() then
    raise exception 'この商品の品番は変えられません' using errcode = '42501';
  end if;
  if p_to is null or p_to < 1 then
    raise exception '品番は1以上で入れてください' using errcode = '22023';
  end if;
  v_max := app.catalog_max_number(v_owner);
  v_to := least(p_to, v_max);
  if v_to = v_from then return v_from; end if;
  perform set_config('app.renumbering', 'on', true);
  if p_kind = 'product' then
    update app.products set product_no = 2000000000 where id = p_id;
  else
    update app.product_options set product_no = 2000000000 where id = p_id;
  end if;
  if v_to < v_from then
    perform app.catalog_numbers_add(v_owner, v_to, v_from - 1, 1000000001);
  else
    perform app.catalog_numbers_add(v_owner, v_from + 1, v_to, 999999999);
  end if;
  perform app.catalog_numbers_add(v_owner, 1000000000, 1999999999, -1000000000);
  if p_kind = 'product' then
    update app.products set product_no = v_to where id = p_id;
  else
    update app.product_options set product_no = v_to where id = p_id;
  end if;
  perform set_config('app.renumbering', '', true);
  update app.marketplace_purchase_drafts d
     set product_no = p.product_no
    from app.products p
   where p.id = d.product_id and p.owner_staff_id = v_owner and d.product_no is distinct from p.product_no;
  return v_to;
end $$;
revoke all on function app.move_catalog_entry(text, uuid, integer) from public;

create or replace function app.move_product_catalog_number(p_product_id uuid, p_to integer)
returns integer language sql security definer set search_path to 'pg_catalog', 'app' as $$
  select app.move_catalog_entry('product', p_product_id, p_to);
$$;

create or replace function app.move_option_catalog_number(p_option_id uuid, p_to integer)
returns integer language sql security definer set search_path to 'pg_catalog', 'app' as $$
  select app.move_catalog_entry('option', p_option_id, p_to);
$$;
revoke all on function app.move_option_catalog_number(uuid, integer) from public;
grant execute on function app.move_option_catalog_number(uuid, integer) to authenticated;

-- 管理アプリで品番を書き換えたとき：行き先の番号が商品か通りで使われていたら、間をずらして入れる。
create or replace function app.move_product_number_on_edit()
returns trigger language plpgsql security definer set search_path to '' as $$
declare
  v_from integer := old.product_no;
  v_to integer := new.product_no;
begin
  if pg_trigger_depth() <> 1 or v_from is null or v_to is null or v_from = v_to
     or new.owner_staff_id is distinct from old.owner_staff_id then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('app.products.product_no', 0));
  if not exists (select 1 from app.products p
                  where p.owner_staff_id = new.owner_staff_id and p.product_no = v_to
                    and p.variant_no = new.variant_no and p.id <> new.id)
     and not exists (select 1 from app.product_options o join app.products p on p.id = o.product_id
                      where p.owner_staff_id = new.owner_staff_id and o.product_no = v_to) then
    return new;
  end if;
  perform set_config('app.product_number_move', new.id::text||':'||v_from||':'||v_to, true);
  new.product_no := 1999999999;
  return new;
end $$;

create or replace function app.finish_product_number_move()
returns trigger language plpgsql security definer set search_path to '' as $$
declare
  v_move text[] := string_to_array(coalesce(current_setting('app.product_number_move', true), ''), ':');
  v_from integer; v_to integer;
begin
  if pg_trigger_depth() <> 1 or array_length(v_move, 1) is distinct from 3 or v_move[1] <> new.id::text then
    return null;
  end if;
  perform set_config('app.product_number_move', '', true);
  v_from := v_move[2]::integer; v_to := v_move[3]::integer;
  update app.products set product_no = 2000000000
   where owner_staff_id = new.owner_staff_id and product_no = v_from;
  if v_to < v_from then
    perform app.catalog_numbers_add(new.owner_staff_id, v_to, v_from - 1, 1000000001);
  else
    perform app.catalog_numbers_add(new.owner_staff_id, v_from + 1, v_to, 999999999);
  end if;
  perform app.catalog_numbers_add(new.owner_staff_id, 1000000000, 1999999998, -1000000000);
  update app.products set product_no = v_to
   where owner_staff_id = new.owner_staff_id and (product_no = 2000000000 or id = new.id);
  update app.marketplace_purchase_drafts d set product_no = p.product_no
    from app.products p
   where p.id = d.product_id and p.owner_staff_id = new.owner_staff_id and d.product_no is distinct from p.product_no;
  return null;
end $$;

create or replace function app.place_product_by_new_maker()
returns trigger language plpgsql security definer set search_path to '' as $$
declare
  v_key text := app.product_maker_key(new.maker);
  v_prev integer; v_next integer; v_last integer; v_to integer; v_max integer; v_cur integer;
begin
  if v_key = '' or v_key = app.product_maker_key(old.maker) or not new.is_active then
    return null;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('app.products.product_no', 0));
  select product_no into v_cur from app.products where id = new.id;
  if v_cur is null then return null; end if;
  select max(product_no) into v_prev from app.products
   where owner_staff_id = new.owner_staff_id and is_active and product_no < v_cur;
  select min(product_no) into v_next from app.products
   where owner_staff_id = new.owner_staff_id and is_active and product_no > v_cur;
  if exists (select 1 from app.products p where p.owner_staff_id = new.owner_staff_id and p.is_active and p.id <> new.id
               and p.product_no in (v_prev, v_next) and app.product_maker_key(p.maker) = v_key) then
    return null;
  end if;
  select max(product_no) into v_last from app.products
   where owner_staff_id = new.owner_staff_id and is_active and id <> new.id and app.product_maker_key(maker) = v_key;
  if v_last is null then return null; end if;
  v_to := case when v_last < v_cur then v_last + 1 else v_last end;
  v_max := app.catalog_max_number(new.owner_staff_id);
  v_to := least(v_to, v_max);
  if v_to = v_cur then return null; end if;
  update app.products set product_no = 2000000000 where id = new.id;
  if v_to < v_cur then
    perform app.catalog_numbers_add(new.owner_staff_id, v_to, v_cur - 1, 1000000001);
  else
    perform app.catalog_numbers_add(new.owner_staff_id, v_cur + 1, v_to, 999999999);
  end if;
  perform app.catalog_numbers_add(new.owner_staff_id, 1000000000, 1999999999, -1000000000);
  update app.products set product_no = v_to where id = new.id;
  update app.marketplace_purchase_drafts d set product_no = p.product_no
    from app.products p
   where p.id = d.product_id and p.owner_staff_id = new.owner_staff_id and d.product_no is distinct from p.product_no;
  return null;
end $$;

-- 品番の重なりを取引の最後に確かめる（商品と通りのあいだ、通りどうし）。
create or replace function app.check_catalog_number_free()
returns trigger language plpgsql security definer set search_path to '' as $$
declare
  v_owner uuid;
  v_no integer;
begin
  if tg_table_name = 'products' then
    select owner_staff_id, product_no into v_owner, v_no from app.products where id = new.id;
    if v_no is null then return null; end if;
    if exists (select 1 from app.product_options o join app.products p on p.id = o.product_id
                where p.owner_staff_id = v_owner and o.product_no = v_no) then
      raise exception '品番%は付属品の通りで使われています。', v_no using errcode = '23505';
    end if;
  else
    select p.owner_staff_id, o.product_no into v_owner, v_no
      from app.product_options o join app.products p on p.id = o.product_id where o.id = new.id;
    if v_no is null then return null; end if;
    if exists (select 1 from app.products where owner_staff_id = v_owner and product_no = v_no)
       or exists (select 1 from app.product_options o join app.products p on p.id = o.product_id
                   where p.owner_staff_id = v_owner and o.product_no = v_no and o.id <> new.id) then
      raise exception '品番%は使われています。', v_no using errcode = '23505';
    end if;
  end if;
  return null;
end $$;

drop trigger if exists products_catalog_number_free on app.products;
create constraint trigger products_catalog_number_free
  after insert or update of product_no on app.products
  deferrable initially deferred for each row execute function app.check_catalog_number_free();
drop trigger if exists product_options_catalog_number_free on app.product_options;
create constraint trigger product_options_catalog_number_free
  after insert or update of product_no on app.product_options
  deferrable initially deferred for each row execute function app.check_catalog_number_free();

-- 補助の仕組みは利用者から直接呼べないようにする（Supabaseは新しい仕組みに anon・authenticated の実行権を自動で付けるため、明示的に外す。Codex指摘）。
revoke execute on function app.catalog_numbers_add(uuid, integer, integer, integer) from public, anon, authenticated;
revoke execute on function app.catalog_max_number(uuid) from public, anon, authenticated;
revoke execute on function app.catalog_model_last_number(uuid, text) from public, anon, authenticated;
revoke execute on function app.next_option_catalog_number(app.products) from public, anon, authenticated;
revoke execute on function app.move_catalog_entry(text, uuid, integer) from public, anon, authenticated;
revoke execute on function app.check_catalog_number_free() from public, anon, authenticated;
revoke execute on function app.shift_product_numbers(uuid, integer, integer) from public, anon, authenticated;
revoke execute on function app.preview_product_option_number(uuid) from public, anon;
revoke execute on function app.move_option_catalog_number(uuid, integer) from public, anon;
grant execute on function app.preview_product_option_number(uuid) to authenticated;
grant execute on function app.move_option_catalog_number(uuid, integer) to authenticated;

-- 番号が空の通りがあれば、管理者ごとに一番大きい番号の次から付ける（2026-12-22時点で通りは0件。Codex指摘で念のため）。
do $$
declare
  r record;
begin
  perform pg_advisory_xact_lock(hashtextextended('app.products.product_no', 0));
  perform set_config('app.renumbering', 'on', true);
  for r in select o.id, p.owner_staff_id from app.product_options o join app.products p on p.id = o.product_id
            where o.product_no is null order by o.created_at, o.id loop
    update app.product_options set product_no = app.catalog_max_number(r.owner_staff_id) + 1 where id = r.id;
  end loop;
  perform set_config('app.renumbering', '', true);
end $$;
