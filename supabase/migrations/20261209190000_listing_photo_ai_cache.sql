-- 2026-12-09 ユーザー指示「通信量を軽くできるところを軽く」：
-- 出品の写真判定（製造年・写真の並びと付属品）は、開くたびに写真の原寸を全部ダウンロードして Gemini に送っていた。
-- 同じ写真の組み合わせなら結果を使い回す（写真が増減・入れ替わると指紋が変わり、もう一度判定する）。
create table if not exists app.listing_photo_ai_cache (
  item_id uuid not null references app.items(id) on delete cascade,
  action text not null check (action in ('manufacture-year','listing-analysis')),
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (item_id, action)
);
alter table app.listing_photo_ai_cache enable row level security;
revoke all on table app.listing_photo_ai_cache from public, anon, authenticated;
grant select, insert, update, delete on table app.listing_photo_ai_cache to service_role;
comment on table app.listing_photo_ai_cache is '出品の写真判定（Gemini）の結果。同じ写真の組み合わせなら使い回し、写真のダウンロードを減らす。Edge関数 delivery-photo-drive だけが使う。';
