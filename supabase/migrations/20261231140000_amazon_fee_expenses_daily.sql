-- 2026-12-31 ユーザー指示：Amazonの手数料を毎日自動で経費に入れる。
--
-- 止まっていた原因：20261204180000 で、大口の照合と精算の処理が app.expenses.card_id を読むようになったが、
-- サーバー側（service_role）に許可したのは card_id の「書き込み」だけで「読み取り」が抜けていた。
-- そのため12/4以降、週1回の取り込みも経費画面の「反映」も permission denied で1件も入らなかった。
grant select (card_id) on app.expenses to service_role;

do $patch$
declare src text; next_src text;
begin
  src := pg_get_functiondef('app.apply_amazon_service_fee_expenses(text,text,text[],text)'::regprocedure);

  -- 今のAmazonの明細名（FBAStorageBilling・FBARemoval）も、保管手数料・返送手数料として入れる。
  next_src := replace(src, $q$in ('fbainventorystoragefee',$q$, $q$in ('fbastoragebilling', 'fbainventorystoragefee',$q$);
  if next_src = src then raise exception '保管手数料の区分が見つかりません'; end if;
  src := next_src;
  next_src := replace(src, $q$in ('fbainventoryreturnfee',$q$, $q$in ('fbaremoval', 'fbainventoryreturnfee',$q$);
  if next_src = src then raise exception '返送手数料の区分が見つかりません'; end if;
  execute next_src;

  -- 月末に作る翌月の入力待ちから、手数料として自動で入る大口を外す（手入力と自動で二重にならないように）。
  src := pg_get_functiondef('app.generate_next_month_fixed_expenses()'::regprocedure);
  next_src := replace(src, E'\n on conflict(target_month,category,name) do nothing;',
    E'\n and not exists(select 1 from app.amazon_fee_expense_links l join app.expenses e on e.id=l.expense_id where e.category::text=src.category and e.name=src.name)\n on conflict(target_month,category,name) do nothing;');
  if next_src = src then raise exception '翌月の入力待ちの処理が見つかりません'; end if;
  execute next_src;
end
$patch$;

-- 保存済みの明細だけを見る（Amazonへの通信はしない）。毎日1:00の取り込み（amazon-daily-inventory-sync）が
-- 明細を保存した後に動かす。経費に入った明細・未反映分から「削除」した明細は一覧に出ないので、二重に入らない。
create or replace function app.apply_pending_amazon_fees()
returns jsonb language plpgsql set search_path to '' as $function$
declare
  market constant text := 'A1VC38T7YXB528';
  account record;
  ids text[];
  actor uuid;
  fees jsonb;
  settled integer;
  result jsonb := '[]'::jsonb;
begin
  select p.user_id into actor from app.staff s join app.profiles p on p.staff_id = s.id
    where s.role = 'admin' and s.is_active order by s.created_at, p.user_id limit 1;
  for account in
    select distinct g.account_key, g.account_label from app.amazon_payout_groups g
     where g.account_label in ('Amazon1', 'Amazon2') order by g.account_label
  loop
    select array_agg(x.transaction_id) into ids from (
      select v.transaction_id from app.v_amazon_unreflected_payments v
       where v.account_key = account.account_key and v.marketplace_id = market
         and v.status in ('RELEASED', 'DEFERRED_RELEASED')
         and (v.transaction_type = 'ServiceFee'
              or (v.transaction_type = 'ShippingService' and v.description = 'LabmanLabelPurchase' and v.amount < 0))
       order by v.posted_at, v.transaction_id limit 500) x;
    fees := case when ids is not null then
      app.apply_amazon_service_fee_expenses(account.account_key, market, ids, account.account_label) end;
    -- 残高不足分の精算（2026-12-04 ユーザー指示）も、週1回を待たずに同じ回で処理する。
    settled := case when actor is not null then
      app.auto_confirm_amazon_debt_settlements(account.account_key, market, account.account_label, actor) end;
    result := result || jsonb_build_object('account', account.account_label, 'expenses', fees, 'settled', settled);
  end loop;
  return result;
end
$function$;
revoke all on function app.apply_pending_amazon_fees() from public, anon, authenticated;

-- 日本時間 毎日1:30
select cron.schedule('amazon-fee-expenses-daily', '30 16 * * *', 'select app.apply_pending_amazon_fees();');

notify pgrst, 'reload schema';
