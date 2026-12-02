-- 2026-12-02 ユーザー指示：「商品リストの638（WX-UR502、Panasonic）が末尾に来た。378（Panasonicの最後）の下に来ないと、
-- それ以降のPanasonicも下に来てしまい、いちいち直さないといけない。こういうのをなくして」。
-- 原因：品番は登録時だけ「同じ型番→同じメーカーの最後の次」に入る。メーカーが空のまま登録し、後からメーカーを入れても品番は動かない。
-- また、Amazonからコピーした型番・メーカーの先頭に見えない文字（U+200E など）が付くと、同じ型番・メーカーと判定できない。
-- 対策：
--   1) 型番・メーカーの判定から見えない文字を除く。保存する値からも除く。
--   2) メーカーを後から入れた・変えたとき、そのメーカーのまとまりの隣にいなければ、まとまりの最後へ自動で移す（後ろはずれる）。
--      手で並べた位置は、メーカーを変えない限り動かさない。

-- 1) 見えない文字（ゼロ幅・方向制御・BOM）を除く
create or replace function app.strip_invisible(p text)
returns text language sql immutable set search_path = '' as $$
  select regexp_replace(p, '[​-‏‪-‮⁠-⁤﻿]', '', 'g');
$$;

create or replace function app.product_maker_key(p_maker text)
returns text language sql immutable set search_path = '' as $$
  select lower(split_part(btrim(regexp_replace(normalize(app.strip_invisible(coalesce(p_maker, '')), NFKC), '\s+', ' ', 'g')), ' ', 1));
$$;

create or replace function app.product_model_key(p_model text)
returns text language sql immutable set search_path = '' as $$
  select upper(btrim(regexp_replace(normalize(app.strip_invisible(coalesce(p_model, '')), NFKC), '\s+', ' ', 'g')));
$$;

create or replace function app.clean_product_text()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.model_no := nullif(btrim(app.strip_invisible(new.model_no)), '');
  new.maker := nullif(btrim(app.strip_invisible(new.maker)), '');
  return new;
end $$;

drop trigger if exists products_a_clean_text on app.products;
create trigger products_a_clean_text
before insert or update of model_no, maker on app.products
for each row execute function app.clean_product_text();

-- 2) メーカーを後から入れた・変えたら、そのメーカーのまとまりの最後へ移す
create or replace function app.place_product_by_new_maker()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_key text := app.product_maker_key(new.maker);
  v_prev integer; v_next integer; v_last integer; v_to integer; v_max integer; v_cur integer;
begin
  if v_key = '' or v_key = app.product_maker_key(old.maker) or not new.is_active then
    return null;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('app.products.product_no', 0));
  -- 同じ文で複数行のメーカーを変えたとき、前の行の移動で番号がずれているので、今の番号を読み直す
  select product_no into v_cur from app.products where id = new.id;
  if v_cur is null then return null; end if;
  -- すでに同じメーカーの隣にいれば動かさない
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
  if v_last is null then return null; end if;  -- 初めてのメーカーはそのまま
  v_to := case when v_last < v_cur then v_last + 1 else v_last end;
  select max(product_no) into v_max from app.products where owner_staff_id = new.owner_staff_id;
  v_to := least(v_to, v_max);
  if v_to = v_cur then return null; end if;
  -- move_product_catalog_number と同じ手順（ログイン確認だけ省く）
  update app.products set product_no = 2000000000 where id = new.id;
  if v_to < v_cur then
    update app.products set product_no = product_no + 1000000001
     where owner_staff_id = new.owner_staff_id and product_no >= v_to and product_no < v_cur;
  else
    update app.products set product_no = product_no + 999999999
     where owner_staff_id = new.owner_staff_id and product_no > v_cur and product_no <= v_to;
  end if;
  update app.products set product_no = product_no - 1000000000
   where owner_staff_id = new.owner_staff_id and product_no >= 1000000000 and product_no < 2000000000;
  update app.products set product_no = v_to where id = new.id;
  update app.marketplace_purchase_drafts d set product_no = p.product_no
    from app.products p
   where p.id = d.product_id and p.owner_staff_id = new.owner_staff_id and d.product_no is distinct from p.product_no;
  return null;
end $$;

revoke all on function app.place_product_by_new_maker() from public, anon, authenticated;

drop trigger if exists products_place_by_new_maker on app.products;
create trigger products_place_by_new_maker
after update of maker on app.products
for each row execute function app.place_product_by_new_maker();

-- 3) 今ずれている638（WX-UR502）：型番の見えない文字を除き、Panasonicのまとまりの最後（378の次）へ移す
do $$
declare v_id uuid; v_owner uuid; v_last integer;
begin
  -- 対象は品番638・型番WX-UR502・Panasonicの1件だけ（1件に決まらなければ何もしない）
  if (select count(*) from app.products where is_active and product_no = 638
        and app.product_model_key(model_no) = 'WX-UR502' and app.product_maker_key(maker) = 'panasonic') <> 1 then
    return;
  end if;
  select id, owner_staff_id into v_id, v_owner from app.products
   where is_active and product_no = 638 and app.product_model_key(model_no) = 'WX-UR502' and app.product_maker_key(maker) = 'panasonic';
  update app.products set model_no = model_no where id = v_id;  -- 見えない文字を除く
  select max(product_no) into v_last from app.products
   where owner_staff_id = v_owner and is_active and id <> v_id and app.product_maker_key(maker) = 'panasonic';
  perform pg_advisory_xact_lock(hashtextextended('app.products.product_no', 0));
  if v_last is not null and v_last + 1 < (select product_no from app.products where id = v_id) then
    update app.products set product_no = 2000000000 where id = v_id;
    update app.products set product_no = product_no + 1000000001
     where owner_staff_id = v_owner and product_no >= v_last + 1 and product_no < 2000000000 and id <> v_id;
    update app.products set product_no = product_no - 1000000000
     where owner_staff_id = v_owner and product_no >= 1000000000 and product_no < 2000000000;
    update app.products set product_no = v_last + 1 where id = v_id;
    update app.marketplace_purchase_drafts d set product_no = p.product_no
      from app.products p where p.id = d.product_id and p.owner_staff_id = v_owner and d.product_no is distinct from p.product_no;
  end if;
end $$;
