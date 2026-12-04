-- 2026-12-04 ユーザー指示：同じ領収書を別の請求月にも登録できないようにする。
-- 土井さんが 11/2 に、10月の配送費3件を請求月「11月」で登録し、6分後に「10月」でも登録して二重請求になった。
-- 同じ人・同じ日付・同じ金額・同じ区分の領収書が、別の請求月に請求対象として（include_in_invoice）すでにあれば保存させない。
-- 名前に通番号（4桁で、その人の品物に実在する番号）が両方にあって、1つも重ならないときは別の品物の送料なので止めない。
-- 同じ人の登録は1つずつ順に調べる（別の月へ同時に登録しても、すり抜けない）。
-- 同じ月の中の同じ日・同じ金額（クリックポストを2通出した等）は止めない。
-- 登録・日付や金額などを変えたときだけ見る（名前だけの変更や、既にある組を直す更新は止めない）。
create or replace function app.receipt_serials(p_text text) returns integer[]
language sql immutable set search_path='' as $$
 select coalesce(array_agg(distinct m[1]::integer order by m[1]::integer),'{}')
   from regexp_matches(upper(normalize(coalesce(p_text,''),NFKC)),'(?:^|[^0-9A-Z¥￥円\-.,])([0-9]{4})(?=[^0-9A-Z円\-.,]|$)','g') m
$$;

-- 名前の4桁のうち、その人が納品担当の品物の通番号として実在するものだけ（関係ない4桁の数字は数えない）
create or replace function app.staff_receipt_serials(p_staff uuid, p_text text) returns integer[]
language sql stable security definer set search_path='' as $$
 select coalesce(array_agg(distinct i.lot_seq order by i.lot_seq),'{}')
   from app.items i where i.deliverer_id=p_staff and i.lot_seq=any(app.receipt_serials(p_text))
$$;
revoke all on function app.staff_receipt_serials(uuid,text) from public,anon,authenticated;

create or replace function app.block_duplicate_receipt() returns trigger
language plpgsql security definer set search_path='' as $$
declare other app.invoice_receipts; mine integer[]; theirs integer[];
begin
 if not new.include_in_invoice or new.document_type='invoice' or new.spent_on is null or new.amount is null then return new; end if;
 if tg_op='UPDATE' and (new.spent_on,new.amount,new.category,new.billing_month,new.include_in_invoice,new.staff_id)
    is not distinct from (old.spent_on,old.amount,old.category,old.billing_month,old.include_in_invoice,old.staff_id) then
  return new;
 end if;
 perform pg_advisory_xact_lock(hashtextextended('receipt-duplicate:'||new.staff_id::text,0));
 mine:=app.staff_receipt_serials(new.staff_id,new.description);
 for other in select * from app.invoice_receipts r
   where r.staff_id=new.staff_id and r.id is distinct from new.id and r.include_in_invoice and r.document_type<>'invoice'
     and r.billing_month<>new.billing_month and r.spent_on=new.spent_on and r.amount=new.amount
     and r.category is not distinct from new.category
   order by r.billing_month loop
  theirs:=app.staff_receipt_serials(new.staff_id,other.description);
  if cardinality(mine)>0 and cardinality(theirs)>0 and not (mine && theirs) then continue; end if;
  raise exception '同じ領収書（%・%円）が%年%月分の請求にすでにあります。二重請求になるので保存できません。',
   to_char(new.spent_on,'FMMM/FMDD'), to_char(new.amount,'FM999,999,999'),
   extract(year from other.billing_month)::int, extract(month from other.billing_month)::int
   using errcode='23505';
 end loop;
 return new;
end $$;
revoke all on function app.block_duplicate_receipt() from public,anon,authenticated;

drop trigger if exists block_duplicate_receipt on app.invoice_receipts;
create trigger block_duplicate_receipt before insert or update on app.invoice_receipts
 for each row execute function app.block_duplicate_receipt();
