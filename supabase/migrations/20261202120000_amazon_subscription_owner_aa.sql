-- 2026-12-02 ユーザー指定：Amazonペイメントの「月額利用料」（ServiceFee / Subscription）は長部（AA）に付ける。
-- 今まではSKUが無い行は Amazon2 だと石嶋（OO）になっていた（12/1 のカード請求の月額利用料が石嶋に付いていた）。
-- 担当は表示のたびに計算しているので、決まりを変えると 12/1 の分も今後の分も長部になる。

create or replace function app.amazon_payout_owner_code(p_sku text, p_account_label text, p_transaction_type text, p_description text)
returns text
language sql
immutable
set search_path to ''
as $$
  select case
    when p_transaction_type = 'ServiceFee' and p_description = 'Subscription' then 'AA'
    else app.amazon_payout_owner_code(p_sku, p_account_label)
  end;
$$;

revoke all on function app.amazon_payout_owner_code(text, text, text, text) from public, anon;
grant execute on function app.amazon_payout_owner_code(text, text, text, text) to authenticated, service_role;

-- 内訳の担当を決める1か所だけを、取引の種類も渡す形に置き換える（ほかは今の定義のまま）。
do $migration$
declare
  v_def text := pg_get_functiondef('app.read_amazon_payout_summary()'::regprocedure);
  v_old text := 'app.amazon_payout_owner_code(r.sku, r.account_label)';
  v_new text := 'app.amazon_payout_owner_code(r.sku, r.account_label, r.transaction_type, r.description)';
begin
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'read_amazon_payout_summary の担当の決め方が想定と違います';
  end if;
  execute replace(v_def, v_old, v_new);
end
$migration$;

-- 60秒残しているダッシュボードの結果を消して、すぐ新しい担当で出す。
delete from app.dashboard_result_cache where name = 'amazon_payout_summary';
