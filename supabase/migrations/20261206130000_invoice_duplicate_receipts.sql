-- 2026-12-06 ユーザー指示：「10月分で請求してるんだから、それが11月に請求されるのはエラー。ダブっている領収書がある場合はエラー」。
-- 新川さんが10月の配送料2件を請求月「11月」にも登録していた（「請求に入れない」にしてあったので金額には入っていないが、
-- 11月分の請求書に付いていて、自動照合は「領収書なし」の一致にしていた）。
-- この月に登録された領収書（請求に入れる・入れないどちらも）のうち、同じ人・同じ日付・同じ金額・同じ区分の領収書が、
-- 別の請求月に請求対象として（include_in_invoice）あるものを返す。決まりは保存時の二重登録の決まり（app.block_duplicate_receipt）と同じ：
-- 名前に通番号（その人の品物に実在する番号）が両方にあって1つも重ならなければ別の品物の送料として数えない。同じ月の中は見ない。
-- 領収書の自動照合（Edge関数 invoice-receipt-ai-check・service_role）が呼ぶ。読むだけで、何も書き換えない。
create function app.invoice_duplicate_receipts(p_staff uuid, p_month date)
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object(
   'id',r.id,'spent_on',r.spent_on,'amount',r.amount,'category',r.category,'description',r.description,
   'included',r.include_in_invoice,'other_month',o.billing_month,'other_approved',o.approved)
   order by r.spent_on,r.amount,r.id),'[]'::jsonb)
 from app.invoice_receipts r
 cross join lateral (
  select x.billing_month,
   exists(select 1 from app.delivery_invoices i join app.delivery_invoice_approvals a on a.invoice_id=i.id
          where i.staff_id=x.staff_id and i.billing_month=x.billing_month) as approved
  from app.invoice_receipts x
  where x.staff_id=r.staff_id and x.id<>r.id and x.include_in_invoice and x.document_type<>'invoice'
    and x.billing_month<>r.billing_month and x.spent_on=r.spent_on and x.amount=r.amount
    and x.category is not distinct from r.category
    and not (cardinality(app.staff_receipt_serials(r.staff_id,r.description))>0
         and cardinality(app.staff_receipt_serials(x.staff_id,x.description))>0
         and not (app.staff_receipt_serials(r.staff_id,r.description) && app.staff_receipt_serials(x.staff_id,x.description)))
  order by x.billing_month limit 1) o
 where p_staff is not null and p_month is not null
   and r.staff_id=p_staff and r.billing_month=p_month and r.document_type<>'invoice'
   and r.spent_on is not null and r.amount is not null
$$;
revoke all on function app.invoice_duplicate_receipts(uuid,date) from public,anon,authenticated;
grant execute on function app.invoice_duplicate_receipts(uuid,date) to service_role;

notify pgrst, 'reload schema';
