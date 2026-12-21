-- 2026-12-22 ユーザー指示「PayPayクレジットを新たに作って」
-- Yahoo!フリマの購入手続きで「PayPayクレジット」（旧PayPayあと払い）を選んだ控えは下4桁が出ない。
-- 支払い方法に「PayPayクレジット」を足し、控えの名前がカードの名前と同じなら、そのカードを在庫登録に入れる。
-- 締め日・支払日は PayPayクレジットの決まり（毎月末締め・翌月27日払い）。

insert into app.payment_cards (name, closing_day, payment_day)
select 'PayPayクレジット', '末', 27
where not exists (select 1 from app.payment_cards where name = 'PayPayクレジット');

create or replace function app.purchase_payment_hint(p_marketplace text, p_item_id text)
returns table (method text, card_last4 text, label text, card_id uuid, card_name text, observed_at timestamptz)
language sql
stable
security definer
set search_path = app, public
as $$
  select o.method, o.card_last4, o.label,
         coalesce(nc.id, lc.id, case when o.method = 'balance' and o.marketplace = 'メルカリ' then mb.id end),
         coalesce(nc.name, lc.name, case when o.method = 'balance' and o.marketplace = 'メルカリ' then mb.name end),
         o.observed_at
  from app.purchase_payment_observations o
  left join app.payment_card_numbers n on n.last4 = o.card_last4
  left join app.payment_cards nc on nc.id = n.card_id and nc.is_active and not nc.expense_only
  -- カード以外の支払い（PayPayクレジットなど）は、控えの名前と同じ名前の支払い方法を使う。旧名「PayPayあと払い」も同じ扱い。
  left join lateral (
    select c.id, c.name from app.payment_cards c
    where o.method = 'other' and c.is_active and not c.expense_only
      and c.name = case when o.label like 'PayPayあと払い%' or o.label like 'PayPayクレジット%' then 'PayPayクレジット' else o.label end
    limit 1
  ) lc on true
  left join lateral (select c.id, c.name from app.payment_cards c where c.name = 'メルカリ残高' and c.is_active limit 1) mb on true
  where app.current_role() is not null
    and o.marketplace = p_marketplace and o.marketplace_item_id = btrim(p_item_id);
$$;

revoke all on function app.purchase_payment_hint(text, text) from public, anon;
grant execute on function app.purchase_payment_hint(text, text) to authenticated;
