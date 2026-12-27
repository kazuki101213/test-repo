-- まとめて取引の組(app.delivery_line_bundles)で、片方の発送日が入ったら同じ組にも同じ日付を入れる。
-- 売上・入金・状態には触らない。戻すとき: drop trigger items_sync_bundle_shipped_on on app.items; drop function app.sync_bundle_shipped_on();
create function app.sync_bundle_shipped_on() returns trigger language plpgsql security definer set search_path to '' as $body$
begin
 if new.shipped_on is null or new.shipped_on is not distinct from old.shipped_on then return null; end if;
 update app.items i set shipped_on = new.shipped_on
 where i.id in (
   select b.member_item_id from app.delivery_line_bundles b
    where b.primary_item_id = coalesce((select x.primary_item_id from app.delivery_line_bundles x where x.member_item_id = new.id limit 1), new.id)
   union
   select x.primary_item_id from app.delivery_line_bundles x where x.member_item_id = new.id
  )
  and i.id <> new.id and i.seller_cancelled_at is null
  and i.status in ('取引中','販売済')
  and i.shipped_on is not distinct from old.shipped_on;
 return null;
end $body$;
revoke all on function app.sync_bundle_shipped_on() from public, anon, authenticated;
create trigger items_sync_bundle_shipped_on after update of shipped_on on app.items
 for each row when (new.shipped_on is not null and new.shipped_on is distinct from old.shipped_on)
 execute function app.sync_bundle_shipped_on();
