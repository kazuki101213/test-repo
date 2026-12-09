-- 2026-12-09 予備リモコンの二重登録を止める。
-- 起きたこと：12/3 に 2546 のリモコン（メルカリ m55371424362）が、在庫のリモコン行が残ったまま予備にも登録され、
-- 12/5 にその写しが 2580 に付けられた（実物なし）。12/4 には 2517 のリモコン（m52354746622）も、予備へ移した後に同じ内容で再登録された。
-- 決まり：利用記録（通番号）付きで予備を登録・変更するとき、同じ仕入先・同じ商品ID・同じ追跡番号の
--   (1) まだ使っていない予備（used_for_item_id が空）。登録・変更する側もまだ使っていない予備のときだけ見る（使用済みは履歴）。
--   (2) 利用記録の最後の通番号と同じ通番号の、在庫の付属品行（同じ品名、リモコンならリモコン）
-- があれば止める。利用記録なしの新規仕入れ（1出品に2個入りなど）は止めない。
-- (2) を同じ通番号だけにするのは、まとめ買い（1出品で複数台、各台にリモコン行）の別の通番号の行を誤って数えないため。
-- 在庫から予備へ移す処理（move_inventory_accessory_to_spares）は、移す元の行だけ数えない。

create or replace function app.guard_spare_duplicate()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_moving uuid := nullif(current_setting('app.spare_move_item', true), '')::uuid;
  v_lot text;
  v_serial text;
begin
  if nullif(btrim(new.usage_note), '') is null or nullif(btrim(new.marketplace_item_id), '') is null then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and new.usage_note is not distinct from old.usage_note
     and new.marketplace is not distinct from old.marketplace
     and new.marketplace_item_id is not distinct from old.marketplace_item_id
     and new.tracking_no is not distinct from old.tracking_no
     and not (old.used_for_item_id is not null and new.used_for_item_id is null) then
    -- 使用済みの予備を未使用に戻すとき（「間違い」など）も見る（Codex 指摘）。
    return new;
  end if;

  v_serial := lower(btrim(app.usage_chain_last(new.usage_note)));

  select coalesce(app.usage_chain_last(s.usage_note), 'なし') into v_lot
  from app.spare_accessories s
  where new.used_for_item_id is null
    and s.id <> new.id and s.used_for_item_id is null
    and s.marketplace is not distinct from new.marketplace
    and s.marketplace_item_id = new.marketplace_item_id
    and s.tracking_no is not distinct from new.tracking_no
  limit 1;
  if found then
    raise exception '同じもの（% %・同じ追跡番号）が、まだ使っていない予備にすでに登録されています（利用記録 %）。二重登録になるので登録できません。予備一覧で確認してください。',
      coalesce(new.marketplace, ''), new.marketplace_item_id, v_lot using errcode = '23505';
  end if;

  select app.product_serial(i.sku, i.lot_seq) into v_lot
  from app.items i
  where i.is_accessory
    and i.id is distinct from v_moving
    and lower(app.product_serial(i.sku, i.lot_seq)) = v_serial
    and i.marketplace::text is not distinct from new.marketplace
    and i.marketplace_item_id = new.marketplace_item_id
    and i.tracking_no is not distinct from new.tracking_no
    and ((new.title ilike '%リモコン%' and i.title ilike '%リモコン%') or btrim(i.title) = btrim(new.title))
  limit 1;
  if found then
    raise exception '同じもの（% %・同じ追跡番号）が、在庫の % 番に付属品として付いています。二重登録になるので登録できません。% 番から予備へ移すときは、利用記録に % と入れて、出てきたリモコンの行を選んでから登録してください。',
      coalesce(new.marketplace, ''), new.marketplace_item_id, upper(v_lot), upper(v_lot), upper(v_lot) using errcode = '23505';
  end if;
  return new;
end;
$function$;

revoke all on function app.guard_spare_duplicate() from public, anon, authenticated;

drop trigger if exists spare_duplicate_guard on app.spare_accessories;
create trigger spare_duplicate_guard
before insert or update of usage_note, marketplace, marketplace_item_id, tracking_no, used_for_item_id on app.spare_accessories
for each row execute function app.guard_spare_duplicate();

create or replace function app.move_inventory_accessory_to_spares(p_item_id uuid, p_spare_input jsonb)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_item app.items%rowtype;
  v_spare_id uuid;
  v_owner_id uuid;
  v_owner_name text;
  v_registered_serial text;
  v_history_item_id uuid;
  v_previous app.spare_accessories%rowtype;
  v_mistaken boolean := coalesce((p_spare_input->>'mistaken')::boolean, false);
begin
  if auth.uid() is null or app.current_role() not in ('admin','purchaser') then
    raise exception '予備一覧へ登録する権限がありません' using errcode='42501';
  end if;
  if p_spare_input is null or jsonb_typeof(p_spare_input) <> 'object' then
    raise exception 'リモコン情報が不正です' using errcode='22023';
  end if;

  select * into v_item from app.items where id=p_item_id for update;
  if not found then raise exception '在庫一覧のリモコン行が見つかりません' using errcode='P0002'; end if;
  if not v_item.is_accessory or v_item.title not ilike '%リモコン%' then
    raise exception '対象は付属品登録されたリモコン行ではありません' using errcode='22023';
  end if;
  if app.current_role() = 'purchaser' and v_item.purchaser_id is distinct from app.current_staff_id() then
    raise exception '担当外のリモコン行は移動できません' using errcode='42501';
  end if;
  if coalesce(p_spare_input->>'usage_note','') !~ '^[0-9]+[a-z]*$' then
    raise exception '利用記録に通番号を入力してください' using errcode='22023';
  end if;
  v_registered_serial := upper(p_spare_input->>'usage_note');
  if v_registered_serial is distinct from app.product_serial(v_item.sku,v_item.lot_seq) then
    raise exception '入力した通番号と在庫行の通番号が一致しません' using errcode='22023';
  end if;

  -- このリモコンが予備から来たものなら、その予備行（同じ商品ID）を前の利用記録として使う。
  select s.* into v_previous from app.spare_accessories s
  where s.used_for_item_id in (v_item.id, v_item.parent_item_id)
    and s.marketplace_item_id is not distinct from v_item.marketplace_item_id
  order by s.created_at desc, s.id desc limit 1;

  if v_mistaken and v_previous.id is not null then
    perform set_config('app.spare_move_item', v_item.id::text, true);
    -- 間違えて付けたもの：元の予備行をそのまま未使用に戻す（今の商品は利用記録に入れない）。
    update app.spare_accessories set used_for_item_id=null, linked_item_id=null, updated_at=now()
    where id=v_previous.id;
    delete from app.items where id=v_item.id;  -- 発送依頼も一緒に消える（on delete cascade）
    perform set_config('app.spare_move_item', '', true);
    return v_previous.id;
  end if;

  v_owner_id := coalesce(nullif(p_spare_input->>'owner_staff_id','')::uuid, v_item.deliverer_id, v_item.purchaser_id, app.current_staff_id());
  if app.current_role() = 'purchaser' and v_owner_id is distinct from app.current_staff_id() and v_owner_id is distinct from v_item.deliverer_id then
    raise exception '保管担当者には自分または商品の納品担当者を指定してください' using errcode='42501';
  end if;
  select name into v_owner_name from app.staff where id=v_owner_id;
  v_owner_name := coalesce(nullif(btrim(p_spare_input->>'owner_name'),''),v_owner_name);
  if nullif(btrim(p_spare_input->>'title'),'') is null then
    raise exception '品名を入力してください' using errcode='22023';
  end if;
  if coalesce(nullif(p_spare_input->>'cost_amount','')::bigint,v_item.cost_amount) < 0 then
    raise exception '仕入金額は0円以上で入力してください' using errcode='22023';
  end if;

  -- 2026-12-09：在庫から予備へ移すときは、移す元のリモコン行がまだ残っている。二重登録の見張りに、この行だけは数えないよう伝える。
  perform set_config('app.spare_move_item', v_item.id::text, true);
  insert into app.spare_accessories (
    source_sku,owner_staff_id,owner_name,purchaser_id,purchased_at,title,manufacturer,model_no,asin,
    cost_amount,marketplace,marketplace_item_id,tracking_no,usage_note,purchase_account_id
  ) values (
    coalesce(nullif(p_spare_input->>'source_sku',''),v_item.sku),
    v_owner_id,v_owner_name,v_item.purchaser_id,
    coalesce(nullif(p_spare_input->>'purchased_at','')::date,v_item.purchased_at),
    btrim(p_spare_input->>'title'),
    nullif(btrim(p_spare_input->>'manufacturer'),''),
    nullif(btrim(p_spare_input->>'model_no'),''),
    nullif(btrim(p_spare_input->>'asin'),''),
    coalesce(nullif(p_spare_input->>'cost_amount','')::bigint,v_item.cost_amount),
    nullif(p_spare_input->>'marketplace',''),
    nullif(p_spare_input->>'marketplace_item_id',''),
    nullif(p_spare_input->>'tracking_no',''),
    -- 間違えて付けたもの（元の予備がない）は今の通番号を残さない。それ以外は前の利用記録に足す。
    case when v_mistaken then null else app.usage_chain_append(v_previous.usage_note, p_spare_input->>'usage_note') end,
    case when p_spare_input ? 'purchase_account_id' then p_spare_input->>'purchase_account_id'
      when v_item.marketplace::text=p_spare_input->>'marketplace' then v_item.purchase_account_id end
  ) returning id into v_spare_id;

  -- Keep the previous spare's usage history on the current body, as Yahoo preparation does.
  if exists (select 1 from app.spare_accessories where used_for_item_id=v_item.id) then
    select id into v_history_item_id from app.items
    where id=v_item.parent_item_id and not is_accessory;
    if v_history_item_id is null then
      raise exception '利用履歴の移行先となる本体が見つかりません。付属品の紐づけを確認してください。' using errcode='22023';
    end if;
    update app.spare_accessories set used_for_item_id=v_history_item_id, updated_at=now()
    where used_for_item_id=v_item.id;
  end if;
  delete from app.items where id=v_item.id;
  perform set_config('app.spare_move_item', '', true);
  return v_spare_id;
end;
$function$;

