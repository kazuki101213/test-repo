-- 3アプリ化：Amazonの入金（ダッシュボードのAmazon Payment）の担当の決め方から、長部（AA）の決め打ちを外す。
-- 「SKUに担当が無いもの・月額利用料・保管料・FBA納品送料・石川さん（EE）の分」は、今まで AA に付けていた。
-- これを「このアプリの持ち主（app.staff.is_owner）」に付ける。長部のアプリでは持ち主が AA なので、結果は今までとまったく同じ。
-- 久保田さんお二人のアプリでは、それぞれ本人に付く。Amazon2 → 石嶋（OO）はそのまま（お二人は Amazon1 だけ使う）。
-- 持ち主の印が無いDB（念のため）は今までどおり AA。

create or replace function app.amazon_payout_owner_code(p_sku text, p_account_label text)
returns text
language sql
stable
set search_path to ''
as $$
  select case
    when p_sku = '123456789' then o.owner -- 2026-11-29 ユーザー指定：長部の商品
    when c.code = 'EE' then o.owner
    when c.code ~ '^[A-Z]{2}$' then c.code
    when p_account_label = 'Amazon2' then 'OO'
    else o.owner
  end
  from (select substring(split_part(coalesce(p_sku, ''), '-', 2) from 1 for 2) as code) c,
       (select coalesce((select s.code from app.staff s where s.is_owner limit 1), 'AA') as owner) o;
$$;

create or replace function app.amazon_payout_owner_code(p_sku text, p_account_label text, p_transaction_type text, p_description text)
returns text
language sql
stable
set search_path to ''
as $$
  select case
    when p_transaction_type = 'ServiceFee' and p_description in ('Subscription', 'FBAStorageBilling', 'FBAPostInboundTransportation')
      then coalesce((select s.code from app.staff s where s.is_owner limit 1), 'AA')
    else app.amazon_payout_owner_code(p_sku, p_account_label)
  end;
$$;

revoke all on function app.amazon_payout_owner_code(text, text) from public, anon;
grant execute on function app.amazon_payout_owner_code(text, text) to authenticated, service_role;
revoke all on function app.amazon_payout_owner_code(text, text, text, text) from public, anon;
grant execute on function app.amazon_payout_owner_code(text, text, text, text) to authenticated, service_role;

-- 画面の担当の切り替え（owners）も、AA・OO の決め打ちに持ち主を足す。長部のアプリでは AA・OO のまま。
do $migration$
declare
  v_def text := pg_get_functiondef('app.read_amazon_payout_summary()'::regprocedure);
  v_old text := 'where s.code in (''AA'', ''OO'')';
  v_new text := 'where s.is_owner or s.code in (''AA'', ''OO'')';
begin
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'read_amazon_payout_summary の担当一覧の決め方が想定と違います';
  end if;
  execute replace(v_def, v_old, v_new);
  if position(v_new in pg_get_functiondef('app.read_amazon_payout_summary()'::regprocedure)) = 0 then
    raise exception 'read_amazon_payout_summary の担当一覧に持ち主が入りませんでした';
  end if;
end
$migration$;

delete from app.dashboard_result_cache where name = 'amazon_payout_summary';
