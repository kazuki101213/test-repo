-- 2026-12-04 ユーザー指示：支払い方法が空欄の経費をなくし、今後も空欄で登録できないようにする。
--   ユーザーの回答（2026-12-04）：
--   ・配送費・固定費・消耗品／梱包資材・旅費交通費・研修費 → セゾンカード
--   ・外注費（納品外注・納品請求書） → 振込
--   ・Amazon2 は 2026年10月に開設。それより前に「Amazon2」と呼んでいたのは別のアカウントなので「Amazon3」とする。
--   Amazonの手数料（FBA・マーケットプレイス配送・出荷作業／返金／返品／販売／返送手数料・大口）は Amazon1売上金。
--     ただし 2026年10月より前の「Amazon大口(石嶋俊紀)」「Amazon大口(3アカ目)」は Amazon1 以外のアカウントなので Amazon3売上金。
--     9/29〜10/12 のAmazonサービス料金CSV取り込み（17件）は、同じ日・同じ金額の行が Amazon1 の明細と重なって
--     取り込まれなかった跡（「同日・同明細・同金額の4件目」）があるため Amazon1。
--   ・納品請求書の承認で作る外注費は、これから振込を入れる。
--   ・すべて埋めたあと、経費の支払い方法を必須（NOT NULL）にする。
--   変更前の値は app.backup_20261204_expense_payment_fill に残す。

create table if not exists app.backup_20261204_expense_payment_fill as
select e.id, e.card_id, now() as backed_up_at from app.expenses e where false;
alter table app.backup_20261204_expense_payment_fill enable row level security;
revoke all on app.backup_20261204_expense_payment_fill from public, anon, authenticated;

insert into app.payment_cards(name, is_active, expense_only)
values ('Amazon1売上金', true, true), ('Amazon2売上金', true, true), ('Amazon3売上金', true, true), ('セゾンカード', true, false), ('振込', true, false)
on conflict (name) do nothing;

do $$
begin
  if (select count(*) from app.payment_cards
       where name in ('Amazon1売上金', 'Amazon3売上金', 'セゾンカード', '振込')) <> 4 then
    raise exception '振り分け先の支払い方法がそろっていません';
  end if;
end $$;

with planned as (
  select e.id,
         case
           when e.name ~ '^Amazon大口[(（](石嶋俊紀|3アカ目)' and e.incurred_on < date '2026-10-01' then 'Amazon3売上金'
           when e.name ~ '^(FBA|マーケットプレイス配送|出荷作業手数料|返金手数料|返品手数料|販売手数料|返送手数料|返送料金|Amazon大口)'
                and (e.incurred_on < date '2026-10-01'
                     or e.memo like '[AmazonCSV:8e6d86141fc1129b18e610a782308e9c13f29cbc47dc3e3320351d3e7dfea100]%') then 'Amazon1売上金'
           when e.category::text = '外注費' then '振込'
           when e.category::text in ('配送費', '固定費', '梱包資材費', '消耗品費', '旅費交通費', '研修費') then 'セゾンカード'
         end as card_name
    from app.expenses e
   where e.card_id is null
), targets as (
  select p.id, c.id as card_id from planned p join app.payment_cards c on c.name = p.card_name
), saved as (
  insert into app.backup_20261204_expense_payment_fill(id, card_id, backed_up_at)
  select e.id, e.card_id, now() from app.expenses e join targets t on t.id = e.id
  returning id
)
update app.expenses e
   set card_id = t.card_id
  from targets t
 where e.id = t.id and e.card_id is null
   and exists (select 1 from saved s where s.id = t.id);

do $$
declare remaining integer;
begin
  select count(*) into remaining from app.expenses where card_id is null;
  if remaining > 0 then
    raise exception '支払い方法が決まらない経費が % 件残っています', remaining;
  end if;
end $$;

-- 納品請求書の承認で作る外注費は振込（2026-12-04 ユーザー回答）。
create or replace function app.approve_delivery_invoice(p_invoice uuid,p_version integer,p_incurred_on date)
returns uuid language plpgsql security invoker set search_path=pg_catalog,app as $$
declare inv app.delivery_invoices; existing uuid; expense uuid; transfer uuid;
begin
 if auth.uid() is null or not app.is_admin()
 or not exists(select 1 from app.staff where id=app.current_staff_id() and is_active) then
  raise exception '請求書を承認できるのは管理者だけです' using errcode='42501';
 end if;
 select * into inv from app.delivery_invoices where id=p_invoice for update;
 if not found then raise exception '請求書が見つかりません'; end if;
 select expense_id into existing from app.delivery_invoice_approvals where invoice_id=inv.id;
 if found then return existing; end if;
 if inv.version<>p_version then raise exception '請求書が更新されました。最新の内容を確認してください'; end if;
 if inv.total<=0 then raise exception '請求金額が0円のため承認できません'; end if;
 select id into transfer from app.payment_cards where name='振込' and is_active;
 if transfer is null then raise exception '支払い方法「振込」が見つからないため承認できません'; end if;
 insert into app.expenses(incurred_on,category,name,amount,card_id,staff_id,memo)
 values((date_trunc('month',inv.billing_month::timestamp) + interval '1 month 9 days')::date,'外注費',
 coalesce(inv.snapshot->'profile'->>'issuer_name','納品担当者')||' '||to_char(inv.billing_month,'YYYY年MM月')||' 請求書',
 inv.total,transfer,inv.staff_id,'納品請求書 '||inv.id::text) returning id into expense;
 insert into app.delivery_invoice_approvals(invoice_id,expense_id) values(inv.id,expense);
 return expense;
end $$;

alter table app.expenses alter column card_id set not null;

notify pgrst, 'reload schema';
