-- 2026-12-22 ユーザー指示「ヤフオクのPayPayクレジットはPayPayカードだから一緒にして。PayPay残高の場合はPayPay残高ね。
--   だからPayPayクレジットを削除して、PayPay残高を入れて新しく。」
-- ・購入手続きの控えが「PayPayクレジット」（旧名「PayPayあと払い」）なら、支払い方法は「PayPayカード」にする。
-- ・ヤフオク・Yahoo!フリマで「PayPay残高」を選んだ控えは、支払い方法「PayPay残高」にする。
-- ・支払い方法の「PayPayクレジット」（20261222010000 で作ったもの）は消す。どこからも使われていないときだけ消す。

insert into app.payment_cards (name)
select 'PayPay残高'
where not exists (select 1 from app.payment_cards where name = 'PayPay残高');

delete from app.payment_cards c
where c.name = 'PayPayクレジット'
  and not exists (select 1 from app.items i where i.card_id = c.id)
  and not exists (select 1 from app.expenses e where e.card_id = c.id)
  and not exists (select 1 from app.expense_drafts e where e.card_id = c.id)
  and not exists (select 1 from app.expense_recurring_drafts e where e.card_id = c.id)
  and not exists (select 1 from app.payment_card_numbers n where n.card_id = c.id);

create or replace function app.purchase_payment_hint(p_marketplace text, p_item_id text)
returns table (method text, card_last4 text, label text, card_id uuid, card_name text, observed_at timestamptz)
language sql
stable
security definer
set search_path = app, public
as $$
  select o.method, o.card_last4, o.label,
         coalesce(nc.id, lc.id, bc.id),
         coalesce(nc.name, lc.name, bc.name),
         o.observed_at
  from app.purchase_payment_observations o
  left join app.payment_card_numbers n on n.last4 = o.card_last4
  left join app.payment_cards nc on nc.id = n.card_id and nc.is_active and not nc.expense_only
  -- カード以外の支払いは、控えの名前と同じ名前の支払い方法を使う。
  -- 「PayPayクレジット」「PayPayあと払い」は PayPayカード と同じもの。
  left join lateral (
    select c.id, c.name from app.payment_cards c
    where o.method = 'other' and c.is_active and not c.expense_only
      and c.name = case when o.label like 'PayPayあと払い%' or o.label like 'PayPayクレジット%' then 'PayPayカード' else o.label end
    limit 1
  ) lc on true
  -- 残高払い：メルカリはメルカリ残高、ヤフオク・Yahoo!フリマはPayPay残高。
  left join lateral (
    select c.id, c.name from app.payment_cards c
    where o.method = 'balance' and c.is_active
      and c.name = case when o.marketplace = 'メルカリ' then 'メルカリ残高'
                        when o.marketplace in ('ヤフオク', 'ヤフフリ') then 'PayPay残高' end
    limit 1
  ) bc on true
  where app.current_role() is not null
    and o.marketplace = p_marketplace and o.marketplace_item_id = btrim(p_item_id);
$$;

revoke all on function app.purchase_payment_hint(text, text) from public, anon;
grant execute on function app.purchase_payment_hint(text, text) to authenticated;
