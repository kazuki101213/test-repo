-- 2026-12-21 ユーザー指示：拡張機能（Amazonの商品ページ）で価格を反映しても、管理アプリの在庫一覧に
-- 「価格を反映しました」と出るようにする（どこまでやったか分からなくなるため）。
-- Edge関数 amazon-listing-price が、Amazonが価格の変更を受け付けたときに1行ずつ残す。管理者だけが読み書きできる。
create table if not exists app.amazon_price_updates (
  id          uuid primary key default gen_random_uuid(),
  item_id     uuid not null references app.items(id) on delete cascade,
  price       integer not null check (price > 0),
  verified    boolean not null default false,
  source      text not null default 'app' check (source in ('app', 'extension')),
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now()
);
create index if not exists amazon_price_updates_item_created on app.amazon_price_updates (item_id, created_at desc);
alter table app.amazon_price_updates enable row level security;
drop policy if exists amazon_price_updates_admin_select on app.amazon_price_updates;
create policy amazon_price_updates_admin_select on app.amazon_price_updates for select to authenticated using (app.is_admin());
drop policy if exists amazon_price_updates_admin_insert on app.amazon_price_updates;
create policy amazon_price_updates_admin_insert on app.amazon_price_updates for insert to authenticated
  with check (app.is_admin() and created_by = auth.uid());
revoke all on app.amazon_price_updates from anon;
grant select, insert on app.amazon_price_updates to authenticated;
