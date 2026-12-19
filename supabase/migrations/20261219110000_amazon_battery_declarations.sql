-- 2026-12-19 2625（ECM-W3S）：Amazonが「電池の数」「電池の重量」を必須にしているのに、カタログに正しい値が無い商品がある。
-- 出品の確認画面で担当者が入れた値を、商品（ASIN）ごとに覚えて次から自動で送る。
create table app.amazon_battery_declarations (
 asin text primary key check (asin ~ '^[0-9A-Z]{10}$'),
 battery_count integer not null check (battery_count between 1 and 100),
 battery_weight_g numeric(8,2) not null check (battery_weight_g > 0 and battery_weight_g <= 10000),
 declared_by uuid references auth.users(id) on delete set null,
 updated_at timestamptz not null default now()
);
comment on column app.amazon_battery_declarations.battery_weight_g is '電池だけの合計の重さ（グラム）。本体・箱は含めない。';
alter table app.amazon_battery_declarations enable row level security;
revoke all on app.amazon_battery_declarations from public, anon, authenticated;
grant select on app.amazon_battery_declarations to authenticated;
grant select, insert, update on app.amazon_battery_declarations to service_role;
-- 読めるのは有効な担当者だけ。書くのは Edge Function（Amazonの事前チェックを通った値だけ）。
create policy amazon_battery_staff_read on app.amazon_battery_declarations for select to authenticated
 using (exists (select 1 from app.staff s where s.id = (select app.current_staff_id()) and s.is_active));
create policy amazon_battery_service on app.amazon_battery_declarations for all to service_role using (true) with check (true);
