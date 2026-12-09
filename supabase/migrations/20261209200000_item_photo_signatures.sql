-- 2026-12-09 ユーザー指示「Supabaseの通信量を軽くできるところを軽く」：
-- Amazon出品の写真照合（amazon-listing-submit の verifyAmazonPhotoCopies）は、こちらの原寸写真（平均約430KB）を
-- 照合のたびにダウンロードして特徴（16×16の平均色）を計算していた（記憶はEdge関数のメモリだけで、1日約136回の読み直し）。
-- 計算した特徴をここに残し、次からは読まずに使う。比べ方・基準は変えない。Edge関数（service_role）だけが読み書きする。
-- 鍵は「保存場所＋ファイルの版」。同じ場所に上書きされる経路（Googleドライブからの写真の復元・写真反映など）では
-- 版（storage.objects の version・eTag・updated_at）が変わるので、古い特徴は使われず、写真から計算し直す。
create table if not exists app.item_photo_signatures (
  photo_key text primary key check (length(photo_key) between 3 and 600),
  ratio double precision not null check (ratio > 0),
  pixels double precision[] not null check (array_length(pixels, 1) = 768 and array_position(pixels, null) is null),
  created_at timestamptz not null default now()
);
alter table app.item_photo_signatures enable row level security;
revoke all on app.item_photo_signatures from anon, authenticated;
grant select, insert on app.item_photo_signatures to service_role;

-- 商品写真の今の版を返す（無い写真は返さない）。照合の鍵を作るためだけに使う。
create or replace function app.item_photo_object_versions(p_paths text[])
 returns table(storage_path text, object_version text)
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select o.name, concat_ws(':', o.version, o.metadata->>'eTag', to_char(o.updated_at at time zone 'UTC', 'YYYYMMDDHH24MISSUS'))
  from storage.objects o
  where o.bucket_id = 'item-photos'
    and o.name = any(coalesce(p_paths, array[]::text[]))
    and cardinality(coalesce(p_paths, array[]::text[])) <= 12
$function$;
revoke all on function app.item_photo_object_versions(text[]) from public, anon, authenticated;
grant execute on function app.item_photo_object_versions(text[]) to service_role;
