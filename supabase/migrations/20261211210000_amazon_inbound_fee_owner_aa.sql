-- 2026-12-11 ユーザー指示「アプリのダッシュボードのAmazon PaymentのFBA納品送料は、長部」：
-- Amazonペイメントの FBA納品送料（ServiceFee / FBAPostInboundTransportation）は長部（AA）に付ける。
-- 今までは SKU が無いため、Amazon2 だと石嶋（OO）になっていた。月額利用料・保管料を長部にする決まりはそのまま。
-- 担当は表示のたびに計算しているので、これまでの分もこれからの分も長部になる。

create or replace function app.amazon_payout_owner_code(p_sku text, p_account_label text, p_transaction_type text, p_description text)
returns text
language sql
immutable
set search_path to ''
as $$
  select case
    when p_transaction_type = 'ServiceFee' and p_description in ('Subscription', 'FBAStorageBilling', 'FBAPostInboundTransportation') then 'AA'
    else app.amazon_payout_owner_code(p_sku, p_account_label)
  end;
$$;

revoke all on function app.amazon_payout_owner_code(text, text, text, text) from public, anon;
grant execute on function app.amazon_payout_owner_code(text, text, text, text) to authenticated, service_role;

-- 60秒残しているダッシュボードの結果を消して、すぐ新しい担当で出す。
delete from app.dashboard_result_cache where name = 'amazon_payout_summary';
