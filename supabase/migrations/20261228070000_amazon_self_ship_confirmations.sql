-- 自己発送：納品者が納品アプリで追跡番号を入れると、アプリがAmazonに出荷通知を送る（2026-12-28 ユーザー指示）。
-- 送った記録を残す表。Edge関数 amazon-self-shipping（service_role）だけが読み書きする。
create table if not exists app.amazon_self_ship_confirmations (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references app.items(id) on delete cascade,
  account text not null check (account in ('amazon-1', 'amazon-2')),
  order_id text not null check (order_id ~ '^\d{3}-\d{7}-\d{7}$'),
  order_item_id text not null check (order_item_id <> ''),
  carrier_code text not null check (carrier_code in ('YAMATO TRANSPORT', 'Japan Post', 'SAGAWA EXPRESS')),
  tracking_no text not null check (tracking_no ~ '^[0-9]{10,14}$'),
  ship_date timestamptz not null,
  requested_by uuid not null references app.staff(id),
  status text not null default 'sending' check (status in ('sending', 'confirmed', 'failed')),
  error text,
  created_at timestamptz not null default now(),
  confirmed_at timestamptz,
  check ((status = 'confirmed') = (confirmed_at is not null))
);

-- 同じ商品で「送信中」か「送信済み」は1件だけ（二重送信を防ぐ）。
create unique index if not exists amazon_self_ship_confirmations_one_live
  on app.amazon_self_ship_confirmations (item_id) where status in ('sending', 'confirmed');

alter table app.amazon_self_ship_confirmations enable row level security;
revoke all on app.amazon_self_ship_confirmations from public, anon, authenticated;
grant select, insert, update on app.amazon_self_ship_confirmations to service_role;

comment on table app.amazon_self_ship_confirmations is
  '自己発送の出荷通知（納品者が追跡番号を入力→Amazon confirmShipment）。amazon-self-shipping 関数だけが書く。';
