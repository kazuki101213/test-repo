-- 2026-12-21 ユーザー指示「支払い方法ってサイトごとで読めないかな」「作って」：
-- 買ったあとの取引画面には支払い方法が出ないため、拡張機能「商品リスト登録」が購入手続きの画面
-- （購入を確定する前）に出ている支払い方法を読み、商品IDごとに控える。
-- 在庫登録（仕入れリストから）の画面は、この控えのカードを最初から入れる。
-- カードは下4桁でしか分からないので、下4桁とカードの対応表を持つ。分からない下4桁は人が選び、その選択を覚える。

create table if not exists app.purchase_payment_observations (
  marketplace          text not null check (marketplace in ('メルカリ', 'ヤフオク', 'ヤフフリ', 'ラクマ')),
  marketplace_item_id  text not null check (marketplace_item_id ~ '^[A-Za-z0-9_-]{4,64}$'),
  method               text not null check (method in ('card', 'balance', 'other')),
  card_last4           text check (card_last4 ~ '^[0-9]{4}$'),
  label                text not null check (char_length(label) between 1 and 80 and (method = 'card' or label !~ '[0-9０-９]')),
  observed_at          timestamptz not null default now(),
  recorded_by          uuid default auth.uid(),
  primary key (marketplace, marketplace_item_id),
  check ((method = 'card') = (card_last4 is not null))
);
alter table app.purchase_payment_observations enable row level security;
revoke all on app.purchase_payment_observations from anon, authenticated;

create table if not exists app.payment_card_numbers (
  last4       text primary key check (last4 ~ '^[0-9]{4}$'),
  card_id     uuid not null references app.payment_cards(id) on delete cascade,
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now()
);
alter table app.payment_card_numbers enable row level security;
revoke all on app.payment_card_numbers from anon, authenticated;

-- 分かっている下4桁（カードの表にある番号、ヤフオクで使っているAMEXの1004）
insert into app.payment_card_numbers (last4, card_id, created_by)
select c.last4, c.id, null from app.payment_cards c
where c.last4 ~ '^[0-9]{4}$' and c.is_active and not c.expense_only
on conflict (last4) do nothing;
insert into app.payment_card_numbers (last4, card_id, created_by)
select '1004', c.id, null from app.payment_cards c where c.name = 'アメックスカード' and c.is_active
on conflict (last4) do nothing;

-- 拡張機能から：購入手続きの画面で見た支払い方法を控える（同じ商品は最後に見たもので上書き）。
create or replace function app.record_purchase_payment(
  p_marketplace text, p_item_id text, p_method text, p_last4 text, p_label text
) returns void
language plpgsql
security definer
set search_path = app, public
as $$
begin
  if app.current_role() is null then
    raise exception '有効な担当者アカウントでログインしてください。' using errcode = '42501';
  end if;
  insert into app.purchase_payment_observations (marketplace, marketplace_item_id, method, card_last4, label, observed_at, recorded_by)
  values (p_marketplace, btrim(p_item_id), p_method, case when p_method = 'card' then p_last4 end,
          left(btrim(regexp_replace(coalesce(p_label, ''), '\s+', ' ', 'g')), 80), now(), auth.uid())
  on conflict (marketplace, marketplace_item_id) do update
    set method = excluded.method, card_last4 = excluded.card_last4, label = excluded.label,
        observed_at = excluded.observed_at, recorded_by = excluded.recorded_by;
end;
$$;

-- 在庫登録の画面から：控えた支払い方法と、対応するカード（分かれば）を返す。
create or replace function app.purchase_payment_hint(p_marketplace text, p_item_id text)
returns table (method text, card_last4 text, label text, card_id uuid, card_name text, observed_at timestamptz)
language sql
stable
security definer
set search_path = app, public
as $$
  select o.method, o.card_last4, o.label,
         coalesce(n.card_id, case when o.method = 'balance' and o.marketplace = 'メルカリ' then mb.id end),
         coalesce(nc.name, case when o.method = 'balance' and o.marketplace = 'メルカリ' then mb.name end),
         o.observed_at
  from app.purchase_payment_observations o
  left join app.payment_card_numbers n on n.last4 = o.card_last4
  left join app.payment_cards nc on nc.id = n.card_id and nc.is_active and not nc.expense_only
  left join lateral (select c.id, c.name from app.payment_cards c where c.name = 'メルカリ残高' and c.is_active limit 1) mb on true
  where app.current_role() is not null
    and o.marketplace = p_marketplace and o.marketplace_item_id = btrim(p_item_id);
$$;

-- 在庫登録の画面から：まだ対応の分からない下4桁を、人が選んだカードとして覚える（決まっている番号は書き換えない）。
create or replace function app.learn_payment_card_number(p_last4 text, p_card_id uuid)
returns void
language plpgsql
security definer
set search_path = app, public
as $$
begin
  if coalesce(app.current_role()::text, '') not in ('admin', 'purchaser') then
    raise exception '仕入れを登録できる担当者でログインしてください。' using errcode = '42501';
  end if;
  if not exists (select 1 from app.payment_cards c where c.id = p_card_id and c.is_active and not c.expense_only) then
    raise exception '支払い方法を確認してください。' using errcode = '22023';
  end if;
  insert into app.payment_card_numbers (last4, card_id, created_by) values (p_last4, p_card_id, auth.uid())
  on conflict (last4) do nothing;
end;
$$;

revoke all on function app.record_purchase_payment(text, text, text, text, text) from public, anon;
revoke all on function app.purchase_payment_hint(text, text) from public, anon;
revoke all on function app.learn_payment_card_number(text, uuid) from public, anon;
grant execute on function app.record_purchase_payment(text, text, text, text, text) to authenticated;
grant execute on function app.purchase_payment_hint(text, text) to authenticated;
grant execute on function app.learn_payment_card_number(text, uuid) to authenticated;
