-- 2026-12-24 ユーザー指示：「裏でこういうルール・こういうデータ、というのをやめて。全部確認して直して」「言ったこと以外のルールは作らないで」。
-- 画面の欄が、その欄のデータではなく別の列から作った値を出していた所を、「欄に本当の値を入れて、画面は欄をそのまま出す」形にそろえる。
-- 既存の値は画面に出ていた値と同じものを入れる（欄に別の値が入っていて食い違う行は0件だった）。

-- ① 購入アカウント（仕入先）：仕入れリストの購入アカウントを purchase_account_id そのものに入れる。
create or replace function app.marketplace_account_id_for_label(p_label text)
returns text language sql immutable set search_path to 'pg_catalog' as $$
  select case p_label when 'メルカリ1' then 'mercari-1' when 'メルカリ2' then 'mercari-2'
    when 'ヤフオク1' then 'auctions-1' when 'ヤフオク2' then 'auctions-2'
    when 'Yahoo!フリマ1' then 'flea-1' when 'Yahoo!フリマ2' then 'flea-2'
    when 'ラクマ1' then 'rakuma-1' end
$$;
revoke all on function app.marketplace_account_id_for_label(text) from public, anon;
grant execute on function app.marketplace_account_id_for_label(text) to authenticated;

-- 在庫・予備を登録・変更したとき、購入アカウントが空なら仕入れリストの購入アカウントを入れる。
create or replace function app.fill_purchase_account_from_draft()
returns trigger language plpgsql security definer set search_path to 'pg_catalog', 'app' as $$
begin
  if new.purchase_account_id is null and nullif(btrim(new.marketplace_item_id),'') is not null then
    if tg_table_name='items' then
      new.purchase_account_id:=app.marketplace_account_id_for_label(
        app.imported_purchase_account(new.marketplace::text,new.marketplace_item_id,new.source_purchase_draft_id));
    else
      new.purchase_account_id:=app.marketplace_account_id_for_label(
        app.imported_purchase_account(new.marketplace::text,new.marketplace_item_id));
    end if;
  end if;
  return new;
end $$;
drop trigger if exists zz_l_items_fill_purchase_account on app.items;
create trigger zz_l_items_fill_purchase_account before insert or update of marketplace, marketplace_item_id, source_purchase_draft_id, purchase_account_id
  on app.items for each row execute function app.fill_purchase_account_from_draft();
drop trigger if exists zz_l_spares_fill_purchase_account on app.spare_accessories;
create trigger zz_l_spares_fill_purchase_account before insert or update of marketplace, marketplace_item_id, purchase_account_id
  on app.spare_accessories for each row execute function app.fill_purchase_account_from_draft();

-- 仕入れリストの行が後から入った・変わったときも、同じ商品の在庫・予備の空の購入アカウントを埋める。
create or replace function app.fill_purchase_account_after_draft()
returns trigger language plpgsql security definer set search_path to 'pg_catalog', 'app' as $$
begin
  if nullif(btrim(new.marketplace_item_id),'') is null then return new; end if;
  update app.items i
     set purchase_account_id=app.marketplace_account_id_for_label(
       app.imported_purchase_account(i.marketplace::text,i.marketplace_item_id,i.source_purchase_draft_id))
   where i.purchase_account_id is null and i.marketplace_item_id=new.marketplace_item_id
     and app.imported_purchase_account(i.marketplace::text,i.marketplace_item_id,i.source_purchase_draft_id) is not null;
  update app.spare_accessories s
     set purchase_account_id=app.marketplace_account_id_for_label(app.imported_purchase_account(s.marketplace::text,s.marketplace_item_id))
   where s.purchase_account_id is null and btrim(s.marketplace_item_id)=new.marketplace_item_id
     and app.imported_purchase_account(s.marketplace::text,s.marketplace_item_id) is not null;
  return new;
end $$;
drop trigger if exists marketplace_purchase_drafts_fill_purchase_account on app.marketplace_purchase_drafts;
create trigger marketplace_purchase_drafts_fill_purchase_account after insert or update of account_label, marketplace_item_id
  on app.marketplace_purchase_drafts for each row execute function app.fill_purchase_account_after_draft();

-- ② 販売アカウント（販売先）：実際の出品記録のアカウントを sales_account_id そのものに入れる。
-- 出品が確認できたとき、販売アカウントが空なら出品のアカウントを入れる（同じ販売先のときだけ）。
create or replace function app.fill_sales_account_from_listing()
returns trigger language plpgsql security definer set search_path to 'pg_catalog', 'app' as $$
begin
  if new.account_id is not null and (new.active or new.verified_sale is not null) then
    update app.items i set sales_account_id=new.account_id
     where i.id=new.item_id and i.sales_account_id is null and i.sales_channel=new.channel;
  end if;
  return new;
end $$;
drop trigger if exists seller_listings_fill_sales_account on app.seller_listings;
create trigger seller_listings_fill_sales_account after insert or update of active, account_id, verified_sale, channel
  on app.seller_listings for each row execute function app.fill_sales_account_from_listing();

-- 出品前（受取前・検品中・商品登録前、未販売）の本体で販売アカウントが空なら、出品するときに使うアカウント（listing_account_for：出品記録、なければ既定）をそのまま欄に入れる。
create or replace function app.fill_planned_sales_account()
returns trigger language plpgsql security definer set search_path to 'pg_catalog', 'app' as $$
begin
  if new.sales_account_id is null and new.sold_on is null and new.status in ('受取前','検品中','商品登録前')
     and not (new.is_accessory and new.parent_item_id is not null and not app.is_standalone_accessory_serial(new.sku,new.lot_seq)) then
    new.sales_account_id:=app.listing_account_for(new);
  end if;
  return new;
end $$;
drop trigger if exists zz_l_items_fill_planned_sales_account on app.items;
create trigger zz_l_items_fill_planned_sales_account before insert or update of sales_channel, sales_account_id, status on app.items
  for each row execute function app.fill_planned_sales_account();

-- 同梱の付属品の販売アカウントは本体と同じ（2026-10-05 ユーザー指示：本体と付属品の販売情報は連動）。
create or replace function app.sync_accessory_sales_account()
returns trigger language plpgsql security definer set search_path to 'pg_catalog', 'app' as $$
begin
  if new.sales_account_id is null and new.is_accessory and new.parent_item_id is not null
     and not app.is_standalone_accessory_serial(new.sku,new.lot_seq) then
    new.sales_account_id:=(select p.sales_account_id from app.items p
      where p.id=new.parent_item_id and not p.is_accessory and p.sales_channel is not distinct from new.sales_channel);
  end if;
  return new;
end $$;
drop trigger if exists items_zx_sync_accessory_sales_account on app.items;
create trigger items_zx_sync_accessory_sales_account before insert on app.items
  for each row execute function app.sync_accessory_sales_account();

-- 本体の販売先と同時に変わったときも、付属品の販売先の同期（items_sync_accessory_sale_date）が済んでから動くよう、名前を items_t_ にする（AFTER トリガーは名前順）。
create or replace function app.push_sales_account_to_accessories()
returns trigger language plpgsql security definer set search_path to 'pg_catalog', 'app' as $$
begin
  if not new.is_accessory and (new.sales_account_id is distinct from old.sales_account_id or new.sales_channel is distinct from old.sales_channel) then
    update app.items a set sales_account_id=new.sales_account_id
     where a.parent_item_id=new.id and a.is_accessory and not app.is_standalone_accessory_serial(a.sku,a.lot_seq)
       and a.sales_channel is not distinct from new.sales_channel
       and a.sales_account_id is distinct from new.sales_account_id;
  end if;
  return new;
end $$;
drop trigger if exists items_push_sales_account_to_accessories on app.items;
drop trigger if exists items_t_push_sales_account_to_accessories on app.items;
create trigger items_t_push_sales_account_to_accessories after update of sales_account_id, sales_channel on app.items
  for each row execute function app.push_sales_account_to_accessories();

-- ③ 画面の「仕入先」「販売先」は欄の値をそのまま出す（仕入れリスト・出品記録・既定アカウントからの補いをやめる）。
create or replace function app.inventory_marketplace_accounts(p_item_id uuid)
 returns jsonb language sql stable security definer set search_path to 'pg_catalog', 'app'
as $function$
  select jsonb_build_object(
    'purchase_account_label',app.marketplace_account_label(i.purchase_account_id),
    'sales_account_label',app.marketplace_account_label(i.sales_account_id),
    -- 別の販売先の出品（同時出品）の表示は、実際の出品記録そのもの（変更なし）。
    'flea_listing_account_label',app.marketplace_account_label(coalesce(other_listing.account_id,
      case when planned.account_id is distinct from listing.account_id and planned.account_id is not null
        then listing.account_id end)))
  from app.items i
  join app.staff viewer on viewer.id=app.current_staff_id() and viewer.is_active
  left join app.items parent on parent.id=i.parent_item_id and not parent.is_accessory
    and i.is_accessory and not app.is_standalone_accessory_serial(i.sku,i.lot_seq)
  left join lateral (
    select l.account_id from app.seller_listings l
    where l.item_id=coalesce(parent.id,i.id) and l.channel=coalesce(parent.sales_channel,i.sales_channel)
      and (l.active or (coalesce(parent.status,i.status)='販売済' and l.verified_sale is not null))
    order by l.active desc,l.observed_at desc nulls last,l.id limit 1
  ) listing on true
  cross join lateral (
    select case when coalesce(parent.status,i.status)='商品登録前' and coalesce(parent.sold_on,i.sold_on) is null
      then case when parent.id is null then i.sales_account_id else parent.sales_account_id end end as account_id
  ) planned
  left join app.seller_listings other_listing on other_listing.item_id=coalesce(parent.id,i.id)
    and other_listing.active and other_listing.observed_status in ('出品中','取引中')
    and other_listing.channel is distinct from coalesce(parent.sales_channel,i.sales_channel)
    and coalesce(parent.sold_on,i.sold_on) is null
  where auth.uid() is not null and i.id=p_item_id and viewer.role in ('admin','purchaser','deliverer')
$function$;

create or replace function app.spare_purchase_account_label(p_spare_id uuid)
 returns text language sql stable security definer set search_path to 'pg_catalog', 'app'
as $function$
  select app.marketplace_account_label(s.purchase_account_id)
  from app.spare_accessories s
  where s.id=p_spare_id and s.used_for_item_id is null and auth.uid() is not null
    and exists(select 1 from app.staff where id=app.current_staff_id() and is_active)
$function$;

-- ④ 納品アプリのビュー：付属品の販売先・販売金額・振込金額は付属品自身の欄を出す（2026-10-07 ユーザー指示「付属品の金額を表示して」）。
do $$
declare d text; n text;
begin
  d:=pg_get_viewdef('app.v_delivery_tasks'::regclass,true);
  n:=replace(d,'CASE
   WHEN i_1_1_1.is_accessory THEN shared.sales_channel
   ELSE i_1_1_1.sales_channel
  END AS sales_channel','i_1_1_1.sales_channel');
  n:=replace(n,'CASE
   WHEN i_1_1_1.is_accessory THEN shared.sold_price
   ELSE i_1_1_1.sold_price
  END AS sold_price','i_1_1_1.sold_price');
  n:=replace(n,'CASE
   WHEN i_1_1_1.is_accessory THEN shared.payout_amount
   ELSE i_1_1_1.payout_amount
  END AS payout_amount','i_1_1_1.payout_amount');
  if n=d or n like '%shared.sales_channel%' or n like '%shared.sold_price%' or n like '%shared.payout_amount%' then
    raise exception 'v_delivery_tasks の置き換えに失敗しました';
  end if;
  execute 'create or replace view app.v_delivery_tasks with (security_invoker=true) as '||n;
end $$;

-- ⑤ 既存データ：画面に出ていた値を欄に入れる（控えを取ってから）。
create table if not exists app.backup_20261224_screen_column_items as
  select id, sku, purchase_account_id, sales_account_id, sales_channel, now() as backed_up_at from app.items;
create table if not exists app.backup_20261224_screen_column_spares as
  select id, purchase_account_id, now() as backed_up_at from app.spare_accessories;
revoke all on app.backup_20261224_screen_column_items from public, anon, authenticated;
revoke all on app.backup_20261224_screen_column_spares from public, anon, authenticated;

update app.items i
   set purchase_account_id=app.marketplace_account_id_for_label(app.imported_purchase_account(i.marketplace::text,i.marketplace_item_id,i.source_purchase_draft_id))
 where i.purchase_account_id is null
   and app.marketplace_account_id_for_label(app.imported_purchase_account(i.marketplace::text,i.marketplace_item_id,i.source_purchase_draft_id)) is not null;

update app.spare_accessories s
   set purchase_account_id=app.marketplace_account_id_for_label(app.imported_purchase_account(s.marketplace::text,s.marketplace_item_id))
 where s.purchase_account_id is null
   and app.marketplace_account_id_for_label(app.imported_purchase_account(s.marketplace::text,s.marketplace_item_id)) is not null;

-- 本体：出品記録（有効、または販売確認済み）→ 販売済みで出品記録が無いものは出品操作の成功履歴。
update app.items i set sales_account_id=src.account_id
from (
  select i2.id, coalesce(listing.account_id, history.account_id) account_id
  from app.items i2
  left join lateral (
    select l.account_id from app.seller_listings l
    where l.item_id=i2.id and l.channel=i2.sales_channel
      and (l.active or (i2.status='販売済' and l.verified_sale is not null))
    order by l.active desc,l.observed_at desc nulls last,l.id limit 1) listing on true
  left join lateral (
    select o.account_id from app.seller_operations o
    where listing.account_id is null and i2.status='販売済'
      and o.item_id=i2.id and o.channel=i2.sales_channel
      and o.kind='listing' and o.status='succeeded' and nullif(o.result->>'external_id','') is not null
    order by o.created_at desc,o.id limit 1) history on true
  where i2.sales_account_id is null
    and not (i2.is_accessory and i2.parent_item_id is not null and not app.is_standalone_accessory_serial(i2.sku,i2.lot_seq))
) src
where i.id=src.id and src.account_id is not null;

-- 出品前の本体：出品するときに使うアカウントを欄に入れる（画面に出ていた値と同じ）。
update app.items i set sales_account_id=app.listing_account_for(i)
 where i.sales_account_id is null and i.sold_on is null and i.status in ('受取前','検品中','商品登録前')
   and not (i.is_accessory and i.parent_item_id is not null and not app.is_standalone_accessory_serial(i.sku,i.lot_seq))
   and app.listing_account_for(i) is not null;

-- 同梱の付属品：販売先を本体に合わせる（連動のルール。食い違っていたのは2649の付属品1件）。
-- ほかの連動の欄（状態・日付・金額・担当者）が本体と全部同じ行だけ、販売先を本体に合わせる（本体の値は変わらない）。
update app.items a set sales_channel=p.sales_channel
  from app.items p
 where p.id=a.parent_item_id and not p.is_accessory and a.is_accessory
   and not app.is_standalone_accessory_serial(a.sku,a.lot_seq)
   and a.sales_channel is distinct from p.sales_channel
   and (a.status,a.packed_on,a.shipped_on,a.returned_on,a.condition,a.sold_on,a.sold_price,a.payout_amount,a.lot_seq,a.deliverer_id)
       is not distinct from (p.status,p.packed_on,p.shipped_on,p.returned_on,p.condition,p.sold_on,p.sold_price,p.payout_amount,p.lot_seq,p.deliverer_id);

-- 同梱の付属品：販売アカウントを本体と同じにする。
update app.items a set sales_account_id=p.sales_account_id
  from app.items p
 where p.id=a.parent_item_id and not p.is_accessory and a.is_accessory
   and not app.is_standalone_accessory_serial(a.sku,a.lot_seq)
   and a.sales_channel is not distinct from p.sales_channel
   and a.sales_account_id is distinct from p.sales_account_id and p.sales_account_id is not null;
