-- 2026-12-04 ユーザー指示：Amazon2の残高が足りずに登録カード（アメックスの従業員カード）から引き落とされた手数料は、
-- 支払い方法をアメックスカードにする。未反映分の「残高不足分の精算」を反映したときに、
-- 「精算済み」の記録と支払い方法の変更を1つの処理で行う（どちらかだけ変わることがないように）。
-- 支払い方法を直すのは Amazon2 だけで、その精算と同じ金額の手数料（同じアカウント、精算日から31日以内、
-- Amazon2売上金払い）が1件だけのとき。1件に決められないときは支払い方法を変えない。
-- 戻り値：支払い方法を直した件数（0か1）。すでに精算済みなら何もせず0。
create or replace function app.confirm_amazon_debt_settlement(
  p_account text, p_marketplace text, p_transaction text, p_account_label text, p_actor uuid
) returns integer
language plpgsql security invoker
set search_path = ''
as $$
declare
  debt app.amazon_payment_transactions%rowtype;
  debt_day date;
  sales_card uuid;
  amex uuid;
  targets uuid[];
  saved integer;
begin
  if p_account !~ '^[0-9a-f]{64}$' or p_marketplace is distinct from 'A1VC38T7YXB528' or p_actor is null then
    raise exception 'Invalid Amazon settlement';
  end if;
  select * into debt from app.amazon_payment_transactions
   where account_key = p_account and marketplace_id = p_marketplace and transaction_id = p_transaction
     and transaction_type = 'DebtRecovery' and description = 'DebtPayment';
  if not found then
    raise exception 'Amazon settlement not found';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('app.apply_amazon_service_fee_expenses', 0));
  insert into app.amazon_payment_review_resolutions(account_key, marketplace_id, transaction_id, resolution, resolved_by)
  values (p_account, p_marketplace, p_transaction, 'settlement_confirmed', p_actor)
  on conflict (account_key, marketplace_id, transaction_id) do nothing;
  get diagnostics saved = row_count;
  if saved = 0 or p_account_label is distinct from 'Amazon2'
     or debt.currency is distinct from 'JPY' or debt.amount is null or debt.amount <= 0
     or trunc(debt.amount) <> debt.amount then
    return 0;
  end if;

  select id into sales_card from app.payment_cards where name = 'Amazon2売上金';
  select id into amex from app.payment_cards where name = 'アメックスカード' and is_active;
  if sales_card is null or amex is null then
    raise exception '支払い方法「Amazon2売上金」または「アメックスカード」が見つかりません';
  end if;
  debt_day := (debt.posted_at at time zone 'Asia/Tokyo')::date;
  select array_agg(distinct e.id) into targets
    from app.expenses e
    join app.amazon_fee_expense_links l on l.expense_id = e.id
   where l.account_key = p_account and l.marketplace_id = p_marketplace
     and e.deleted_at is null and e.card_id = sales_card
     and e.amount = debt.amount::bigint
     and e.incurred_on between debt_day - 31 and debt_day;
  if coalesce(cardinality(targets), 0) <> 1 then
    return 0;
  end if;
  update app.expenses set card_id = amex where id = targets[1] and card_id = sales_card;
  return 1;
end
$$;

revoke all on function app.confirm_amazon_debt_settlement(text, text, text, text, uuid) from public, anon, authenticated;
grant execute on function app.confirm_amazon_debt_settlement(text, text, text, text, uuid) to service_role;
notify pgrst, 'reload schema';
