-- 2026-12-07 写真の小さい版（サムネイル）。一覧では長辺400pxの小さい版を出し、原寸は開いたときだけ取る。
-- 小さい版の置き場所は原寸の名前から決まる（sku/uuid.jpg → sku/thumbs/uuid.jpg）。それ以外の名前は入れられない。

create or replace function app.item_photo_thumb_path(p_storage_path text)
returns text language sql immutable as $$
  select case when p_storage_path ~ '^[^/]+(/[^/]+)*/[^/]+$'
    then regexp_replace(p_storage_path, '/([^/]+)$', '/thumbs/\1') end
$$;

alter table app.item_photos add column if not exists thumb_path text;
alter table app.item_photos drop constraint if exists item_photos_thumb_path_check;
alter table app.item_photos add constraint item_photos_thumb_path_check
  check (thumb_path is null or thumb_path = app.item_photo_thumb_path(storage_path));

-- 既存の写真の小さい版を、画面で表示した人の端末が作って上げたあとに登録する。
-- 上げられるのは storage の insert ポリシーを満たす人だけなので、実在の確認で上げた権限も確かめられる。
create or replace function app.register_item_photo_thumb(p_photo_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare photo app.item_photos; target text;
begin
  if auth.uid() is null then raise exception 'ログインしてください' using errcode = '42501'; end if;
  select * into photo from app.item_photos where id = p_photo_id;
  if not found or photo.archived_at is not null then return null; end if;
  if not exists (
    select 1 from app.items i where i.id = photo.item_id
      and (app.current_role() = any (array['admin'::app.staff_role, 'purchaser'::app.staff_role]) or i.deliverer_id = app.current_staff_id())
  ) then raise exception 'この写真は登録できません' using errcode = '42501'; end if;
  target := app.item_photo_thumb_path(photo.storage_path);
  if target is null or not exists (select 1 from storage.objects o where o.bucket_id = 'item-photos' and o.name = target) then
    return null;
  end if;
  update app.item_photos set thumb_path = target where id = p_photo_id and thumb_path is distinct from target;
  return target;
end $$;

revoke all on function app.register_item_photo_thumb(uuid) from public, anon;
grant execute on function app.register_item_photo_thumb(uuid) to authenticated;
grant execute on function app.item_photo_thumb_path(text) to authenticated, service_role;

-- 30日後にGoogleドライブへ移すときは小さい版も消すので、登録も外す（戻したあとは画面で作り直す）。
create or replace function app.mark_item_photo_archived(p_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $function$
begin
  update app.item_photos p set archived_at = now(), thumb_path = null
  from app.items i
  where p.id = p_id and i.id = p.item_id and p.archived_at is null and p.drive_file_id is not null
    and not exists (
      select 1 from app.items m
      where m.lot_seq = i.lot_seq
        and (m.status::text <> '販売済' or coalesce(m.sold_on, m.shipped_on) is null
          or coalesce(m.sold_on, m.shipped_on) >= (now() at time zone 'Asia/Tokyo')::date - 30)
    );
  return found;
end $function$;
