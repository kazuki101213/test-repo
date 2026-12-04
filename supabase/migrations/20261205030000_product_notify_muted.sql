-- 2026-12-04 ユーザー指示：商品リストのサイズの右にチェックボックス。付けた商品はフリマウォッチの通知（見張り）から外す。
alter table app.products add column if not exists notify_muted boolean not null default false;
comment on column app.products.notify_muted is '通知しない（フリマウォッチの見張りから外す）。商品リストのチェックボックス。';
