-- 写真の保存量を無料枠（1GB）に収めるため、売れてから30日を過ぎ、
-- Googleドライブに保存済みの写真を、アプリの保存場所（Storage）から外す（2026-11-30 ユーザー指示）。
-- ・写真の行（item_photos）は消さない。archived_at を付けて、画面の写真一覧から外す。
--   行を消すと写真確認（photo_reviews）や写真登録日時が消えるため。
-- ・同じ通番号の商品がすべて「販売済」で、売れて（発送して）から30日を過ぎたときだけ対象にする。
--   一覧は通番号単位で写真を見せるので、まだ動いている商品が同じ通番号にあれば外さない。
-- ・返品などで「販売済」でなくなった商品の写真は、写真一覧を開いたときにGoogleドライブから戻す。

alter table app.item_photos add column if not exists archived_at timestamptz;

create or replace function app.item_photo_archive_candidates(p_limit integer default 200)
returns table(id uuid, item_id uuid, storage_path text, drive_file_id text, serial text, size_bytes bigint)
language sql stable security definer set search_path = '' as $$
  select p.id, p.item_id, p.storage_path, p.drive_file_id,
    app.product_serial(i.sku, i.lot_seq), (o.metadata->>'size')::bigint
  from app.item_photos p
  join app.items i on i.id = p.item_id
  join storage.objects o on o.bucket_id = 'item-photos' and o.name = p.storage_path
  where p.archived_at is null and p.drive_file_id is not null
    and not exists (
      select 1 from app.items m
      where m.lot_seq = i.lot_seq
        and (m.status::text <> '販売済' or coalesce(m.sold_on, m.shipped_on) is null
          or coalesce(m.sold_on, m.shipped_on) >= (now() at time zone 'Asia/Tokyo')::date - 30)
    )
  order by coalesce(i.sold_on, i.shipped_on), p.id
  limit greatest(1, least(coalesce(p_limit, 200), 500));
$$;
revoke all on function app.item_photo_archive_candidates(integer) from public, anon, authenticated;
grant execute on function app.item_photo_archive_candidates(integer) to service_role;

-- 保存場所から消す直前に印を付ける。対象の条件をここでもう一度確かめ、変わっていたら付けない。
-- 保存場所から消せなかったときは mark_item_photo_restored で印を外す。
create or replace function app.mark_item_photo_archived(p_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update app.item_photos p set archived_at = now()
  from app.items i
  where p.id = p_id and i.id = p.item_id and p.archived_at is null and p.drive_file_id is not null
    and not exists (
      select 1 from app.items m
      where m.lot_seq = i.lot_seq
        and (m.status::text <> '販売済' or coalesce(m.sold_on, m.shipped_on) is null
          or coalesce(m.sold_on, m.shipped_on) >= (now() at time zone 'Asia/Tokyo')::date - 30)
    );
  return found;
end $$;
revoke all on function app.mark_item_photo_archived(uuid) from public, anon, authenticated;
grant execute on function app.mark_item_photo_archived(uuid) to service_role;

create or replace function app.mark_item_photo_restored(p_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update app.item_photos p set archived_at = null where p.id = p_id and p.archived_at is not null;
  return found;
end $$;
revoke all on function app.mark_item_photo_restored(uuid) from public, anon, authenticated;
grant execute on function app.mark_item_photo_restored(uuid) to service_role;
