-- 2026-12-31：手数料が経費に入らなかった時だけ、管理アプリの通知で知らせる。
begin;
do $$
declare k text := repeat('b', 64); m text := 'A1VC38T7YXB528'; msg text; pushes integer;
begin
  if has_function_privilege('authenticated', 'app.check_amazon_fee_health()', 'execute') then raise exception '画面から動かせてしまう'; end if;
  insert into app.payment_cards(name) select 'アメックスカード'
    where not exists (select 1 from app.payment_cards where name = 'アメックスカード');
  insert into app.amazon_payout_groups(account_key, account_label, group_id, fetched_at) values (k, 'Amazon2', 'fee-notice', now());
  insert into app.amazon_payment_transactions(account_key, marketplace_id, transaction_id, posted_at, transaction_type, status, description, amount, currency, fetched_at)
    values (k, m, 'n-ok', now(), 'ServiceFee', 'RELEASED', 'FBAStorageBilling', -703, 'JPY', now());

  -- 入れ忘れは、見回りがその場で入れて、知らせない。
  if app.check_amazon_fee_health() <> 0 then raise exception '入れられた時に知らせた'; end if;
  if not exists (select 1 from app.amazon_fee_expense_links where account_key = k and transaction_id = 'n-ok') then raise exception '見回りが入れ直していない'; end if;

  -- 登録がエラーになった時（12/4からの権限不足と同じ形）：1回だけ知らせ、同じ週は繰り返さない。
  insert into app.amazon_payment_transactions(account_key, marketplace_id, transaction_id, posted_at, transaction_type, status, description, amount, currency, fetched_at)
    values (k, m, 'n-1', now(), 'ServiceFee', 'RELEASED', 'FBAPostInboundTransportation', -855, 'JPY', now()),
           (k, m, 'n-2', now(), 'ServiceFee', 'RELEASED', 'Subscription', -5390, 'JPY', now());
  update app.payment_cards set is_active = false where name = 'Amazon2売上金';
  select count(*) into pushes from app.admin_push_events;
  if app.check_amazon_fee_health() <> 1 or app.check_amazon_fee_health() <> 0 then raise exception '失敗の知らせの数が違う'; end if;
  select message into msg from app.sale_notices where source_key like '%amazon-fee-health%unbooked%';
  if msg is distinct from 'Amazon2の手数料 2件（合計6,245円）を、経費に自動で入れられませんでした' then raise exception '文が違う: %', msg; end if;
  if (select count(*) from app.admin_push_events) <= pushes then raise exception 'プッシュ通知に積まれていない'; end if;

  -- 直ったら入り、知らせは増えない。
  update app.payment_cards set is_active = true where name = 'Amazon2売上金';
  if app.check_amazon_fee_health() <> 0 then raise exception '直ったあとも知らせた'; end if;

  -- 明細の取り込みが止まった時。取れたことのないアカウント（Amazon1）では鳴らない。
  update app.amazon_payment_transactions set fetched_at = now() - interval '27 hours' where account_key = k;
  if app.check_amazon_fee_health() <> 1 or app.check_amazon_fee_health() <> 0 then raise exception '取り込みが止まった知らせの数が違う'; end if;
  if exists (select 1 from app.sale_notices where source_key like '%amazon-fee-health%' and message like 'Amazon1%') then raise exception 'Amazon1で鳴った'; end if;
end $$;
rollback;
