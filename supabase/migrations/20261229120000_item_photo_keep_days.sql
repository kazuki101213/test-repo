-- アプリに置く写真を減らすため、Googleドライブだけにする時期を「売れてから30日」より早める。
-- 日数は app.item_photo_keep_days() の1か所で決める。次に変えるときもここだけ直せばよい。
-- ドライブに同じ写真があるのを確かめてから外す流れと、返品などで「販売済」でなくなったときに戻す流れは変えない。

create or replace function app.item_photo_keep_days()
returns integer language sql immutable set search_path = '' as $$ select 14 $$;
revoke all on function app.item_photo_keep_days() from public, anon, authenticated;
grant execute on function app.item_photo_keep_days() to service_role;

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
          or coalesce(m.sold_on, m.shipped_on) >= (now() at time zone 'Asia/Tokyo')::date - app.item_photo_keep_days())
    )
  order by coalesce(i.sold_on, i.shipped_on), p.id
  limit greatest(1, least(coalesce(p_limit, 200), 500));
$$;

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
          or coalesce(m.sold_on, m.shipped_on) >= (now() at time zone 'Asia/Tokyo')::date - app.item_photo_keep_days())
    );
  return found;
end $function$;
