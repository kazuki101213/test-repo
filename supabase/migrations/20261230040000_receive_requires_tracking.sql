-- 2026-12-30 ユーザー指示：追跡番号が入っていない商品は「受取」を完了できないようにし、受取の確認画面で追跡番号を入れられるようにする。
-- これまでは付属品の番号だけを見ていて、本体の番号が空でも検品中へ進めた。
-- 追跡番号のない発送として登録済みの商品（untracked_shipping_method）は、今までどおり受取できる。

-- 受取の前に追跡番号が要るのに空のもの（本体と、結び付いた付属品）。条件は items_sync_status の付属品待ちと同じ。
create or replace function app.receive_missing_tracking_rows(p_item_id uuid)
returns table(item_id uuid, sku text, title text, is_accessory boolean)
language sql stable security definer set search_path to 'pg_catalog','app'
as $$
  select i.id, i.sku, i.title, i.is_accessory
  from app.items i
  where (i.id=p_item_id or (i.parent_item_id=p_item_id and i.is_accessory
          and not app.is_standalone_accessory_serial(i.sku,i.lot_seq)))
    and nullif(btrim(i.tracking_no),'') is null and i.untracked_shipping_method is null
    and not coalesce(i.marketplace in ('Amazon返品','動作品Amazon返品'),false)
    and i.sold_on is null and i.returned_on is null
  order by i.is_accessory, i.sku
$$;
revoke all on function app.receive_missing_tracking_rows(uuid) from public, anon, authenticated;

-- 受取の確認画面が、入力欄を出すために読む。操作できる人だけが読める。
create or replace function app.receive_missing_tracking(p_item_id uuid)
returns table(item_id uuid, sku text, title text, is_accessory boolean)
language plpgsql stable security definer set search_path to 'pg_catalog','app'
as $$
declare actor uuid:=app.current_staff_id();
begin
  if auth.uid() is null or actor is null or not exists(select 1 from app.staff s where s.id=actor and s.is_active)
    or not exists(select 1 from app.items i where i.id=p_item_id
      and coalesce(app.is_admin() or (app.current_role()='purchaser' and i.purchaser_id=actor) or i.deliverer_id=actor,false)) then
    raise exception 'この商品を操作できません' using errcode='42501';
  end if;
  return query select r.item_id, r.sku, r.title, r.is_accessory from app.receive_missing_tracking_rows(p_item_id) r;
end $$;
revoke all on function app.receive_missing_tracking(uuid) from public, anon;
grant execute on function app.receive_missing_tracking(uuid) to authenticated;

-- 番号の保存と受取を1回で行う。受取できなければ番号も保存しない。
-- p_tracking は {"商品のid":"追跡番号"}。すでに番号が入っているものは書き換えない。
create or replace function app.receive_inventory_item(
  p_item_id uuid, p_expected_status app.item_status, p_tracking jsonb default '{}'::jsonb, p_request_id uuid default gen_random_uuid()
) returns void
language plpgsql security definer set search_path to 'pg_catalog','app'
as $$
declare r record; v_tracking text;
begin
  perform 1 from app.items where id=p_item_id for update;
  for r in select m.item_id from app.receive_missing_tracking_rows(p_item_id) m loop
    v_tracking:=nullif(btrim(p_tracking->>r.item_id::text),'');
    continue when v_tracking is null;
    if length(v_tracking)>40 or v_tracking !~ '^[0-9A-Za-z-]+$' then
      raise exception '追跡番号は数字・英字・ハイフンの40文字までで入れてください' using errcode='22023';
    end if;
    update app.items set tracking_no=v_tracking where id=r.item_id;
  end loop;
  -- 権限・状態・二重送信の確認はここで行う。止まれば、上の番号の保存も取り消される。
  perform app.perform_inventory_action(p_item_id,'receive',p_expected_status,null,p_request_id);
end $$;
revoke all on function app.receive_inventory_item(uuid,app.item_status,jsonb,uuid) from public, anon;
grant execute on function app.receive_inventory_item(uuid,app.item_status,jsonb,uuid) to authenticated;

-- 「受取」そのものも、本体の番号が空なら止める（古い画面が開いたままでも進まないように）。
do $patch$
declare
  v_sig regprocedure:='app.perform_inventory_action(uuid,text,app.item_status,text,uuid)'::regprocedure;
  v_src text:=pg_get_functiondef(v_sig);
  v_from constant text:=$x$then raise exception '受取前の商品ではありません';end if;
  target:='検品中';$x$;
  v_to constant text:=$x$then raise exception '受取前の商品ではありません';end if;
  if nullif(btrim(i.tracking_no),'') is null and i.untracked_shipping_method is null then
    raise exception '追跡番号が未登録のため、受取に進めません。画面を開き直して「受取」を押し、追跡番号を入れてください' using errcode='22023';
  end if;
  target:='検品中';$x$;
begin
  if (length(v_src)-length(replace(v_src,v_from,'')))/length(v_from)<>1 then
    raise exception 'patch target not found exactly once in perform_inventory_action';
  end if;
  execute replace(v_src,v_from,v_to);
end $patch$;
