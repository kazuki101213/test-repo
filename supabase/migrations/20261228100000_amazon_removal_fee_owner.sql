-- 2026-12-28 ユーザー指示「長部に直す」：FBA在庫の返送手数料（ServiceFee / FBARemoval）を、このアプリの持ち主（長部のアプリでは AA）に付ける。
-- 返送手数料の明細には SKU が付かないため、これまでは「Amazon2 で SKU なし → 石嶋（OO）」に入っていた（12/27 の 874円）。
-- Amazon2 で返送した商品は全部長部の分（2532・2467・2533・2489・2469・2550）。月額利用料・保管料・FBA納品送料と同じ扱いにする。
create or replace function app.amazon_payout_owner_code(p_sku text, p_account_label text, p_transaction_type text, p_description text)
returns text
language sql
stable
set search_path to ''
as $$
  select case
    when p_transaction_type = 'ServiceFee' and p_description in ('Subscription', 'FBAStorageBilling', 'FBAPostInboundTransportation', 'FBARemoval')
      then coalesce((select s.code from app.staff s where s.is_owner limit 1), 'AA')
    else app.amazon_payout_owner_code(p_sku, p_account_label)
  end;
$$;

revoke all on function app.amazon_payout_owner_code(text, text, text, text) from public, anon;
grant execute on function app.amazon_payout_owner_code(text, text, text, text) to authenticated, service_role;

-- 画面の控え（最大60秒）を消して、すぐ新しい振り分けで出す（Codex指摘）。
delete from app.dashboard_result_cache where name = 'amazon_payout_summary';
