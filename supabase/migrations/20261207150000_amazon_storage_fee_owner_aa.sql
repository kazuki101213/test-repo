-- 2026-12-07 ユーザー指定「保管料は長部一輝で大丈夫」：Amazonペイメントの FBA在庫保管手数料（ServiceFee / FBAStorageBilling）は長部（AA）に付ける。
-- 今までは SKU が無い行は Amazon2 だと石嶋（OO）になっていた（12/7 の振込の −703円）。
-- 担当は表示のたびに計算しているので、12/7 の分も今後の分も長部になる。月額利用料（Subscription）を長部にする決まりはそのまま。

create or replace function app.amazon_payout_owner_code(p_sku text, p_account_label text, p_transaction_type text, p_description text)
returns text
language sql
immutable
set search_path to ''
as $$
  select case
    when p_transaction_type = 'ServiceFee' and p_description in ('Subscription', 'FBAStorageBilling') then 'AA'
    else app.amazon_payout_owner_code(p_sku, p_account_label)
  end;
$$;

revoke all on function app.amazon_payout_owner_code(text, text, text, text) from public, anon;
grant execute on function app.amazon_payout_owner_code(text, text, text, text) to authenticated, service_role;

-- 60秒残しているダッシュボードの結果を消して、すぐ新しい担当で出す。
delete from app.dashboard_result_cache where name = 'amazon_payout_summary';
