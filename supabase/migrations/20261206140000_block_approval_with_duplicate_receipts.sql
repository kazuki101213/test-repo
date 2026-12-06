-- 2026-12-06 ユーザー指示：「2重だから取り消したやつを承認している。ここを変えないとまた同じことが起きるので変えて」。
-- 土井さんの巻きダンボール（10/15・1,848円）が10月分と11月分の両方の請求に入ったまま、11月分も承認された。
-- 自動照合は品物の行で「一致」にし、二重の確認は配送費（同じ通番号）しか見ていなかった。
-- 承認のときに、この請求書の立替（請求に入れたもの）に、ほかの月の請求に入っている領収書と同じもの
-- （同じ人・同じ日付・同じ金額・同じ区分。通番号が両方にあって重ならなければ別の品物。app.invoice_duplicate_receipts と同じ決まり）
-- があれば承認させない。請求に入れていない（請求対象外の）重複は金額に入らないので、承認は止めない（自動照合で要確認に出す）。
create function app.invoice_approval_duplicates(p_invoice uuid)
returns text language plpgsql stable security definer set search_path='' as $$
declare inv app.delivery_invoices; found_text text;
begin
 if auth.uid() is null or not app.is_admin() then raise exception '管理者だけが使えます' using errcode='42501'; end if;
 select * into inv from app.delivery_invoices where id=p_invoice;
 if not found then return null; end if;
 select string_agg(to_char((d->>'spent_on')::date,'FMMM/FMDD')||'・'||to_char((d->>'amount')::bigint,'FM999,999,999')||'円'
   ||coalesce('・'||nullif(d->>'category',''),'')
   ||'（'||extract(year from (d->>'other_month')::date)::int||'年'||extract(month from (d->>'other_month')::date)::int||'月分'
   ||case when (d->>'other_approved')::boolean then 'で清算済み' else 'で請求済み' end||'）','／' order by d->>'spent_on',d->>'amount')
  into found_text
  from jsonb_array_elements(app.invoice_duplicate_receipts(inv.staff_id,inv.billing_month)) d
  where exists(select 1 from jsonb_array_elements(coalesce(inv.snapshot->'receipt_lines','[]'::jsonb)) l
               where l->>'id'=d->>'id' and coalesce((l->>'include_in_invoice')::boolean,true));
 return found_text;
end $$;
revoke all on function app.invoice_approval_duplicates(uuid) from public,anon;
grant execute on function app.invoice_approval_duplicates(uuid) to authenticated;

create or replace function app.approve_delivery_invoice(p_invoice uuid, p_version integer, p_incurred_on date)
 returns uuid
 language plpgsql
 set search_path to 'pg_catalog', 'app'
as $function$
declare inv app.delivery_invoices; existing uuid; expense uuid; transfer uuid; duplicates text;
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
 -- 2026-12-06 ほかの月の請求に入っている領収書が、この請求書にも入っていれば承認させない（二重請求）
 duplicates:=app.invoice_approval_duplicates(inv.id);
 if duplicates is not null then
  raise exception 'ほかの月で請求した領収書がこの請求書にも入っているため承認できません（二重請求）：%。この月の立替から外してから承認してください。',duplicates
   using errcode='23505';
 end if;
 select id into transfer from app.payment_cards where name='振込' and is_active;
 if transfer is null then raise exception '支払い方法「振込」が見つからないため承認できません'; end if;
 insert into app.expenses(incurred_on,category,name,amount,card_id,staff_id,memo)
 values((date_trunc('month',inv.billing_month::timestamp) + interval '1 month 9 days')::date,'外注費',
 coalesce(inv.snapshot->'profile'->>'issuer_name','納品担当者')||' '||to_char(inv.billing_month,'YYYY年MM月')||' 請求書',
 inv.total,transfer,inv.staff_id,'納品請求書 '||inv.id::text) returning id into expense;
 insert into app.delivery_invoice_approvals(invoice_id,expense_id) values(inv.id,expense);
 return expense;
end $function$;

notify pgrst, 'reload schema';
