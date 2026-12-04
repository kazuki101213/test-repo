-- 2026-12-04 ユーザー指示：
--  1) Amazonの大口（月額利用料）の経費名を「Amazon1大口」「Amazon2大口」に統一する（Amazon1＝長部一輝、Amazon2＝石嶋俊紀）。
--     既存の経費は、名前と支払い方法から決まるものだけ直す：
--       「Amazon大口」「Amazon大口(長部一輝)」で Amazon1売上金払い → Amazon1大口
--       「Amazon大口(石嶋俊紀)」で 2026-10-01 以降 → Amazon2大口
--     （2026年5〜7月の「Amazon大口(石嶋俊紀)」「Amazon大口(3アカ目)」は Amazon3売上金払いで、ユーザー確認待ちのため変えない）
--     変更前の名前は app.backup_20261204_amazon_plan_names に残す。
--  2) Amazon2の「残高不足分の精算」を自動で処理する。週1回の手数料取り込み（service-fees）のたびに、
--     まだ精算済みになっていない精算について、同じ金額・精算日から31日以内・Amazon2売上金払いの手数料が1件だけなら、
--     支払い方法をアメックスカードにして精算済みにする（1つの処理で）。決められないものは残して、画面の「反映」で扱う。

create table if not exists app.backup_20261204_amazon_plan_names as
select e.id, e.name, now() as backed_up_at from app.expenses e where false;
alter table app.backup_20261204_amazon_plan_names enable row level security;
revoke all on app.backup_20261204_amazon_plan_names from public, anon, authenticated;

with targets as (
  select e.id,
         case when e.name in ('Amazon大口', 'Amazon大口(長部一輝)') and c.name = 'Amazon1売上金' then 'Amazon1大口'
              when e.name = 'Amazon大口(石嶋俊紀)' and e.incurred_on >= date '2026-10-01'
                   and c.name in ('Amazon2売上金', 'アメックスカード') then 'Amazon2大口' end as new_name
    from app.expenses e left join app.payment_cards c on c.id = e.card_id
   where e.name in ('Amazon大口', 'Amazon大口(長部一輝)', 'Amazon大口(石嶋俊紀)') and e.deleted_at is null
), saved as (
  insert into app.backup_20261204_amazon_plan_names(id, name, backed_up_at)
  select e.id, e.name, now() from app.expenses e join targets t on t.id = e.id where t.new_name is not null
  returning id
)
update app.expenses e set name = t.new_name
  from targets t
 where e.id = t.id and t.new_name is not null and exists (select 1 from saved s where s.id = t.id);

create or replace function app.apply_amazon_service_fee_expenses(
  p_account text, p_marketplace text, p_transactions text[], p_account_label text
) returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  fee app.amazon_payment_transactions%rowtype;
  expense_category app.expenses.category%type;
  expense_date date;
  expense_amount bigint;
  expense_name text;
  candidate_names text[];
  fee_kind text;
  method_id uuid;
  expense_id uuid;
  existing_ids uuid[];
  created integer := 0;
  matched integer := 0;
  linked integer := 0;
  zero integer := 0;
  review integer := 0;
begin
  if p_account !~ '^[0-9a-f]{64}$' or p_marketplace is distinct from 'A1VC38T7YXB528'
    or p_account_label is null or p_account_label not in ('Amazon1', 'Amazon2')
    or coalesce(cardinality(p_transactions), 0) not between 1 and 500 then
    raise exception 'Invalid Amazon service fee batch';
  end if;

  select id into strict method_id
    from app.payment_cards where name = p_account_label || '売上金' and is_active and expense_only;
  -- Serialize matching and creation across Amazon accounts and simultaneous retries.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('app.apply_amazon_service_fee_expenses', 0));

  for fee in
    select t.* from app.amazon_payment_transactions t
    where t.account_key = p_account and t.marketplace_id = p_marketplace
      and t.transaction_id = any(p_transactions)
      and (t.transaction_type = 'ServiceFee'
           or (t.transaction_type = 'ShippingService' and t.description = 'LabmanLabelPurchase' and t.amount < 0))
      and t.status in ('RELEASED', 'DEFERRED_RELEASED')
    order by t.posted_at, t.transaction_id
  loop
    if exists (select 1 from app.amazon_fee_expense_links l where l.account_key = p_account
       and l.marketplace_id = p_marketplace and l.transaction_id = fee.transaction_id) then
      linked := linked + 1;
      continue;
    end if;

    if fee.currency is distinct from 'JPY' or fee.amount is null
      or trunc(fee.amount) <> fee.amount or abs(fee.amount) > 9007199254740991 then
      review := review + 1;
      continue;
    end if;

    if fee.amount = 0 then
      insert into app.amazon_fee_expense_links(account_key, marketplace_id, transaction_id, resolution)
      values (p_account, p_marketplace, fee.transaction_id, 'zero');
      zero := zero + 1;
      continue;
    end if;

    expense_date := (fee.posted_at at time zone 'Asia/Tokyo')::date;
    expense_amount := -fee.amount;
    fee_kind := pg_catalog.lower(pg_catalog.regexp_replace(coalesce(fee.description, ''), '[^a-zA-Z]', '', 'g'));
    case
      when fee.transaction_type = 'ShippingService' then
        -- 2026-12-04 ユーザー指示：Amazonで買った配送ラベル代は配送費。
        expense_category := '配送費';
        expense_name := 'Amazon 配送ラベル代';
        candidate_names := array[expense_name];
      when fee_kind in ('subscription', 'subscriptionfee') then
        expense_category := '固定費';
        -- 2026-12-04 ユーザー指示：大口は「Amazon1大口」「Amazon2大口」に統一（Amazon1＝長部一輝、Amazon2＝石嶋俊紀）。
        expense_name := p_account_label || '大口';
        -- 旧い人名つきの名前は候補に入れない（Amazon3売上金払いの「Amazon大口(石嶋俊紀)」と結び付かないように）。
        candidate_names := array[expense_name, 'Amazon大口', 'Amazon大口(1アカ目)', 'Amazon大口(2アカ目)', 'Amazon月額利用料', 'Amazon 月額利用料'];
      when fee_kind in ('fbapostinboundtransportation', 'inboundtransportationfee', 'fbainboundtransportationfee') then
        expense_category := '配送費';
        expense_name := 'Amazon 納品時の輸送手数料';
        candidate_names := array[expense_name, 'Amazon FBAパートナーキャリアの配送料', 'Amazon FBAパートナーキャリアの配送料:', 'FBA納品送料'];
      when fee_kind in ('fbainventorystoragefee', 'fbastoragefee', 'storagefee', 'longtermstoragefee', 'agedinventorysurcharge') then
        expense_category := '保管料';
        expense_name := 'Amazon FBA保管手数料';
        candidate_names := array[expense_name, 'Amazon FBA保管手数料：', 'Amazon FBA在庫保管手数料'];
      when fee_kind in ('fbainventoryreturnfee', 'fbainventoryremovalfee', 'fbaremovalfee', 'returnfee', 'removalfee') then
        expense_category := '配送費';
        expense_name := 'Amazon FBA在庫の返送手数料';
        candidate_names := array[expense_name, expense_name || ':'];
      when fee_kind in ('fbainventorydisposalfee', 'fbadisposalfee', 'disposalfee') then
        expense_category := '支払手数料';
        expense_name := 'Amazon FBA在庫の廃棄手数料';
        candidate_names := array[expense_name];
      else
        expense_category := '支払手数料';
        expense_name := 'Amazon サービス料金';
        candidate_names := array[expense_name];
    end case;

    -- A real expense may already have been recorded by a person or the older CSV import.
    select array_agg(e.id order by e.id) into existing_ids
    from app.expenses e
    where e.incurred_on = expense_date and e.category = expense_category and e.amount = expense_amount
      and e.name = any(candidate_names) and e.deleted_at is null
      -- 大口は、そのアカウントの売上金払いの経費とだけ結び付ける（別アカウントの同日・同額と取り違えない）。
      and (expense_category is distinct from '固定費' or e.card_id = method_id)
      and not exists (
        select 1 from app.amazon_fee_expense_links l
        join app.amazon_payment_transactions t using (account_key, marketplace_id, transaction_id)
        where l.expense_id = e.id and t.transaction_type in ('ServiceFee', 'ShippingService')
      );

    if cardinality(existing_ids) > 1 or exists (
      select 1 from app.amazon_fee_expense_links l where l.expense_id = any(existing_ids)
    ) then
      review := review + 1;
      continue;
    end if;

    if cardinality(existing_ids) = 1 then
      insert into app.amazon_fee_expense_links(account_key, marketplace_id, transaction_id, expense_id, resolution)
      values (p_account, p_marketplace, fee.transaction_id, existing_ids[1], 'matched_existing');
      matched := matched + 1;
    else
      insert into app.expenses(incurred_on, category, name, amount, card_id, memo)
      values (expense_date, expense_category, expense_name, expense_amount, method_id,
        pg_catalog.concat_ws(' / ', p_account_label, nullif(fee.description, ''), '取引ID ' || fee.transaction_id))
      returning id into expense_id;
      insert into app.amazon_fee_expense_links(account_key, marketplace_id, transaction_id, expense_id, resolution)
      values (p_account, p_marketplace, fee.transaction_id, expense_id, 'created');
      created := created + 1;
    end if;
  end loop;

  return jsonb_build_object('created', created, 'matched', matched, 'linked', linked, 'zero', zero, 'review', review);
end
$$;


revoke all on function app.apply_amazon_service_fee_expenses(text, text, text[], text) from public, anon, authenticated;
grant execute on function app.apply_amazon_service_fee_expenses(text, text, text[], text) to service_role;
notify pgrst, 'reload schema';

create or replace function app.auto_confirm_amazon_debt_settlements(
  p_account text, p_marketplace text, p_account_label text, p_actor uuid
) returns integer
language plpgsql security invoker
set search_path = ''
as $$
declare
  debt app.amazon_payment_transactions%rowtype;
  sales_card uuid;
  amex uuid;
  targets uuid[];
  done integer := 0;
begin
  if p_account !~ '^[0-9a-f]{64}$' or p_marketplace is distinct from 'A1VC38T7YXB528' or p_actor is null then
    raise exception 'Invalid Amazon settlement batch';
  end if;
  if p_account_label is distinct from 'Amazon2' then
    return 0;
  end if;
  select id into sales_card from app.payment_cards where name = 'Amazon2売上金';
  select id into amex from app.payment_cards where name = 'アメックスカード' and is_active;
  if sales_card is null or amex is null then
    raise exception '支払い方法「Amazon2売上金」または「アメックスカード」が見つかりません';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('app.apply_amazon_service_fee_expenses', 0));
  for debt in
    select t.* from app.amazon_payment_transactions t
     where t.account_key = p_account and t.marketplace_id = p_marketplace
       and t.transaction_type = 'DebtRecovery' and t.description = 'DebtPayment'
       and t.currency = 'JPY' and t.amount > 0 and trunc(t.amount) = t.amount
       and t.status = 'RELEASED'
       and not exists (select 1 from app.amazon_payment_review_resolutions r
                        where r.account_key = t.account_key and r.marketplace_id = t.marketplace_id
                          and r.transaction_id = t.transaction_id)
     order by t.posted_at, t.transaction_id
  loop
    select array_agg(distinct e.id) into targets
      from app.expenses e
      join app.amazon_fee_expense_links l on l.expense_id = e.id
     where l.account_key = p_account and l.marketplace_id = p_marketplace
       and e.deleted_at is null and e.card_id = sales_card
       and e.amount = debt.amount::bigint
       and e.incurred_on between (debt.posted_at at time zone 'Asia/Tokyo')::date - 31
                             and (debt.posted_at at time zone 'Asia/Tokyo')::date;
    continue when coalesce(cardinality(targets), 0) <> 1;
    update app.expenses set card_id = amex where id = targets[1] and card_id = sales_card;
    insert into app.amazon_payment_review_resolutions(account_key, marketplace_id, transaction_id, resolution, resolved_by)
    values (p_account, p_marketplace, debt.transaction_id, 'settlement_confirmed', p_actor)
    on conflict (account_key, marketplace_id, transaction_id) do nothing;
    done := done + 1;
  end loop;
  return done;
end
$$;

-- 精算の処理（confirm_amazon_debt_settlement・auto_confirm_amazon_debt_settlements）はサーバー側（service_role）で
-- 経費の支払い方法だけを書き換える。service_role には経費の更新権限がなかったので、card_id の列だけ許可する。
grant update (card_id) on app.expenses to service_role;
revoke all on function app.auto_confirm_amazon_debt_settlements(text, text, text, uuid) from public, anon, authenticated;
grant execute on function app.auto_confirm_amazon_debt_settlements(text, text, text, uuid) to service_role;
notify pgrst, 'reload schema';
