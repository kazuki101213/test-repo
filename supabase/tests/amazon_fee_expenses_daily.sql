-- 2026-12-31：Amazonの手数料を毎日自動で経費に入れる。サーバー側の権限（service_role）でも動くことを確かめる。
begin;
do $$
declare k text := repeat('a', 64); m text := 'A1VC38T7YXB528';
begin
  if has_function_privilege('authenticated', 'app.apply_pending_amazon_fees()', 'execute') then
    raise exception '画面から手数料の登録を動かせてしまう';
  end if;
  insert into app.payment_cards(name) select 'アメックスカード'
    where not exists (select 1 from app.payment_cards where name = 'アメックスカード');
  insert into app.amazon_payout_groups(account_key, account_label, group_id, fetched_at)
    values (k, 'Amazon2', 'fee-daily', now());
  insert into app.amazon_payment_transactions(account_key, marketplace_id, transaction_id, posted_at, transaction_type, status, description, amount, currency, breakdowns, item_breakdowns, fetched_at)
  select k, m, x.id, '2026-12-06 15:35:34+00', x.type, x.status, x.description, x.amount, x.currency, '[]', '[]', now()
    from (values ('d-sub', 'ServiceFee', 'RELEASED', 'Subscription', -5390, 'JPY'),
                 ('d-storage', 'ServiceFee', 'RELEASED', 'FBAStorageBilling', -703, 'JPY'),
                 ('d-removal', 'ServiceFee', 'RELEASED', 'FBARemoval', -874, 'JPY'),
                 ('d-in1', 'ServiceFee', 'RELEASED', 'FBAPostInboundTransportation', -855, 'JPY'),
                 ('d-in2', 'ServiceFee', 'RELEASED', 'FBAPostInboundTransportation', -855, 'JPY'),
                 ('d-label', 'ShippingService', 'RELEASED', 'LabmanLabelPurchase', -540, 'JPY'),
                 ('d-wait', 'ServiceFee', 'DEFERRED', 'Subscription', -100, 'JPY'),
                 ('d-drop', 'ServiceFee', 'RELEASED', 'Subscription', -200, 'JPY'),
                 ('d-debt', 'DebtRecovery', 'RELEASED', 'DebtPayment', 5390, 'JPY'),
                 ('d-order', 'Shipment', 'RELEASED', 'Order Payment', 20000, 'JPY')) x(id, type, status, description, amount, currency);
  insert into app.amazon_payment_review_resolutions(account_key, marketplace_id, transaction_id, resolution, resolved_by)
    select k, m, 'd-drop', 'dismissed', p.user_id from app.profiles p limit 1;
end $$;

-- 12/4から止まっていた所：Edge関数と同じ権限で、大口の照合と精算が動く。
set local role service_role;
do $$
begin
  if (app.apply_amazon_service_fee_expenses(repeat('a', 64), 'A1VC38T7YXB528', array['d-sub'], 'Amazon2') ->> 'created') <> '1' then
    raise exception 'サーバー側の権限で手数料を経費に入れられない';
  end if;
  if app.auto_confirm_amazon_debt_settlements(repeat('a', 64), 'A1VC38T7YXB528', 'Amazon2', '11111111-1111-1111-1111-111111111111') <> 1 then
    raise exception 'サーバー側の権限で精算を処理できない';
  end if;
end $$;
reset role;

do $$
declare k text := repeat('a', 64); r jsonb;
begin
  r := app.apply_pending_amazon_fees();
  if (r #>> '{0,expenses,created}') is distinct from '5' then raise exception '登録の数が違う: %', r; end if;
  if (select string_agg(e.category || ':' || e.name || ':' || e.amount, ',' order by l.transaction_id)
        from app.amazon_fee_expense_links l join app.expenses e on e.id = l.expense_id where l.account_key = k)
     is distinct from '配送費:Amazon 納品時の輸送手数料:855,配送費:Amazon 納品時の輸送手数料:855,配送費:Amazon 配送ラベル代:540,'
       || '配送費:Amazon FBA在庫の返送手数料:874,保管料:Amazon FBA保管手数料:703,固定費:Amazon2大口:5390' then
    raise exception '区分・名前・金額が違う: %', (select string_agg(e.category || ':' || e.name || ':' || e.amount, ',' order by l.transaction_id)
        from app.amazon_fee_expense_links l join app.expenses e on e.id = l.expense_id where l.account_key = k);
  end if;
  -- もう一度動かしても、画面・週1回の処理が同じ明細を渡しても増えない。
  r := app.apply_pending_amazon_fees();
  if (r #>> '{0,expenses}') is not null then raise exception '同じ明細をもう一度登録した: %', r; end if;
  r := app.apply_amazon_service_fee_expenses(k, 'A1VC38T7YXB528', array['d-sub', 'd-storage'], 'Amazon2');
  if (r ->> 'linked') <> '2' or (r ->> 'created') <> '0' then raise exception '二重に登録した: %', r; end if;
end $$;

-- 月末に作る翌月の入力待ちに、自動で入る大口は出さない（ほかの固定費は出す）。
do $$
declare today date := (now() at time zone 'Asia/Tokyo')::date; src text;
begin
  update app.expenses set incurred_on = today where name = 'Amazon2大口';
  insert into app.expenses(incurred_on, category, name, amount, card_id)
    select today, '固定費', '手数料テストの固定費', 100, c.id from app.payment_cards c where c.name = 'アメックスカード';
  src := pg_get_functiondef('app.generate_next_month_fixed_expenses()'::regprocedure);
  execute replace(replace(src, 'app.generate_next_month_fixed_expenses()', 'pg_temp.month_end_drafts()'),
    'today_jst <> next_month - 1', 'false');
  perform pg_temp.month_end_drafts();
  if not exists (select 1 from app.expense_drafts where name = '手数料テストの固定費') then raise exception 'ほかの固定費の入力待ちが出ない'; end if;
  if exists (select 1 from app.expense_drafts where name = 'Amazon2大口') then raise exception '自動で入る大口の入力待ちが出る'; end if;
end $$;
rollback;
