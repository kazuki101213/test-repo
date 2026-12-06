-- 2026-12-06 土井さん「2572がずっと受取前で次に進めない（手元に届いて検品済み）」。
-- 原因：追跡番号のない付属品を本体に結び付けると、本体は受取前で保留される（hold_parent_until_linked_accessories_tracked）。
-- 付属品の追跡番号が入ったときは保留を外すが、付属品を消したとき・別の本体へ付け替えたとき・付属品でなくしたときは外していなかった。
-- 2572 は 12/3 にリモコンが結び付けられて受取前になり、1分後にリモコンが消されたが、本体は受取前のまま残った。
-- 直し方：保留していた付属品（追跡番号なし・発送方法なし・Amazon返品でない・未販売・未返品）が本体から離れたら、
-- ほかに保留する付属品がなければ、追跡番号が入ったときと同じやり方（tracking_no を同じ値で更新して状態を決め直す）で保留を外す。
create or replace function app.release_parent_when_accessory_leaves()
returns trigger
language plpgsql
security definer
set search_path to 'pg_catalog','app'
as $function$
declare parent uuid;
begin
 if not old.is_accessory or old.parent_item_id is null then return coalesce(new,old); end if;
 if tg_op='UPDATE' and new.parent_item_id is not distinct from old.parent_item_id and new.is_accessory then return new; end if;
 -- 離れた付属品が本体を保留していたときだけ（ほかの理由で受取前の本体は触らない）
 if app.is_standalone_accessory_serial(old.sku,old.lot_seq)
    or nullif(btrim(old.tracking_no),'') is not null or old.untracked_shipping_method is not null
    or coalesce(old.marketplace in ('Amazon返品','動作品Amazon返品'),false)
    or old.sold_on is not null or old.returned_on is not null then
   return coalesce(new,old);
 end if;
 parent:=old.parent_item_id;
 if exists (
   select 1 from app.items a where a.parent_item_id=parent and a.is_accessory and a.id<>old.id
     and not app.is_standalone_accessory_serial(a.sku,a.lot_seq)
     and nullif(btrim(a.tracking_no),'') is null and a.untracked_shipping_method is null
     and not coalesce(a.marketplace in ('Amazon返品','動作品Amazon返品'),false)
     and a.sold_on is null and a.returned_on is null) then
   return coalesce(new,old);
 end if;
 update app.items p set tracking_no=p.tracking_no
 where p.id=parent and not p.is_accessory and p.status='受取前'
   and p.sold_on is null and p.returned_on is null
   and (nullif(btrim(p.tracking_no),'') is not null or p.untracked_shipping_method is not null);
 return coalesce(new,old);
end $function$;

revoke all on function app.release_parent_when_accessory_leaves() from public, anon, authenticated;

drop trigger if exists items_release_parent_when_accessory_leaves on app.items;
create trigger items_release_parent_when_accessory_leaves
 after delete or update of parent_item_id, is_accessory on app.items
 for each row execute function app.release_parent_when_accessory_leaves();
