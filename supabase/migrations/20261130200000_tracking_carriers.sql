-- 2026-11-30 ユーザー指示：追跡番号の「↗」で配送業者を自動判断して追跡ページを開く。決まった業者を覚えておく表。
-- サーバー処理（tracking-carrier、サービスロール）だけが読み書きする。
create table if not exists app.tracking_carriers (
  tracking_no text primary key check (tracking_no ~ '^\d{10,14}$'),
  carrier text not null check (carrier in ('yamato', 'japanpost', 'sagawa')),
  first_date date,
  checked_at timestamptz not null default now()
);
alter table app.tracking_carriers enable row level security;
revoke all on app.tracking_carriers from public, anon, authenticated;
grant select, insert, update on app.tracking_carriers to service_role;
