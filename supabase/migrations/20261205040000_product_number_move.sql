-- 2026-12-04 ユーザー指摘：商品情報の編集で品番を変えると「products_owner_product_no_variant_key」のエラーで保存できない
-- （例：361 UBP-X800 を 138 にしたい。138 には別の商品がある）。
-- 品番を、ほかの商品が使っている番号に変えたら、その番号に入れて間の商品を1つずつずらす（登録時・メーカー変更時と同じ考え方）。
-- 同じ品番の通り（variant_no 違い）も一緒に動かす。仕入れリストの品番の控えも直す。
-- 画面・拡張機能など、どこから品番を変えても同じ動きにするため、DBのトリガーで行う。
-- 内部の付け直し（shift_product_numbers・メーカー変更の並べ直し）はトリガーの中の更新なので対象外（pg_trigger_depth()=1 のときだけ）。
-- 一時的によける番号（10億台・20億）は既存の移動の仕組みと同じ。品番は数千までなので重ならない。
-- 1つの更新文で複数の商品の品番を、ほかの商品とぶつかる番号へ同時に変えることは想定しない（画面・拡張機能は1件ずつ）。
create or replace function app.move_product_number_on_edit()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_from integer := old.product_no;
  v_to integer := new.product_no;
begin
  if pg_trigger_depth() <> 1 or v_from is null or v_to is null or v_from = v_to
     or new.owner_staff_id is distinct from old.owner_staff_id then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('app.products.product_no', 0));
  -- 本当にぶつかる（同じ品番・同じ通り番号の別の行がある）ときだけ動かす。
  -- 品番をまとめてずらす更新（既存の移動の仕組みなど）では、同じ通り番号どうしはぶつからないので、ここは通らない。
  if not exists (select 1 from app.products p
                  where p.owner_staff_id = new.owner_staff_id and p.product_no = v_to
                    and p.variant_no = new.variant_no and p.id <> new.id) then
    return new;  -- 空いている番号へはそのまま
  end if;
  -- この行はいったん外（1999999999）へ出し、更新のあと（AFTERのトリガー）で間をずらして入れる。
  perform set_config('app.product_number_move', new.id::text||':'||v_from||':'||v_to, true);
  new.product_no := 1999999999;
  return new;
end $function$;
revoke all on function app.move_product_number_on_edit() from public, anon, authenticated;

create or replace function app.finish_product_number_move()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_move text[] := string_to_array(coalesce(current_setting('app.product_number_move', true), ''), ':');
  v_from integer; v_to integer;
begin
  if pg_trigger_depth() <> 1 or array_length(v_move, 1) is distinct from 3 or v_move[1] <> new.id::text then
    return null;
  end if;
  perform set_config('app.product_number_move', '', true);
  v_from := v_move[2]::integer; v_to := v_move[3]::integer;
  -- 1) 同じ品番の通り（この行以外）も一時的によける
  update app.products set product_no = 2000000000
   where owner_staff_id = new.owner_staff_id and product_no = v_from;
  -- 2) 間の商品を1つずつずらす（この行は外にいるので重ならない）
  if v_to < v_from then
    update app.products set product_no = product_no + 1000000001
     where owner_staff_id = new.owner_staff_id and product_no >= v_to and product_no < v_from;
  else
    update app.products set product_no = product_no + 999999999
     where owner_staff_id = new.owner_staff_id and product_no > v_from and product_no <= v_to;
  end if;
  update app.products set product_no = product_no - 1000000000
   where owner_staff_id = new.owner_staff_id and product_no >= 1000000000 and product_no < 1999999999;
  -- 3) 通りとこの行を新しい番号へ
  update app.products set product_no = v_to
   where owner_staff_id = new.owner_staff_id and (product_no = 2000000000 or id = new.id);
  -- 4) 仕入れリストの品番の控え
  update app.marketplace_purchase_drafts d set product_no = p.product_no
    from app.products p
   where p.id = d.product_id and p.owner_staff_id = new.owner_staff_id and d.product_no is distinct from p.product_no;
  return null;
end $function$;
revoke all on function app.finish_product_number_move() from public, anon, authenticated;

drop trigger if exists products_move_number_on_edit on app.products;
create trigger products_move_number_on_edit before update of product_no on app.products
  for each row execute function app.move_product_number_on_edit();
drop trigger if exists products_move_number_finish on app.products;
create trigger products_move_number_finish after update of product_no on app.products
  for each row execute function app.finish_product_number_move();
