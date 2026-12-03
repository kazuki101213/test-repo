-- 2026-12-03 領収書の自動照合（Gemini）：画面から直接読めない・同じ写真は1回だけ読む・読み中は重ねない。
begin;
insert into auth.users(id,email) values('99990000-0000-0000-0000-000000000077','receipt-ai@example.invalid');
do $$
declare actor uuid:='99990000-0000-0000-0000-000000000077'; worker uuid; receipt uuid:=gen_random_uuid(); result jsonb;
begin
 select id into worker from app.staff where code='DD';
 insert into app.delivery_invoice_profiles(staff_id,details,enabled,unit_price,tax_percent) values(worker,'{"issuer_name":"検証担当者"}',true,500,10) on conflict(staff_id) do nothing;
 insert into app.invoice_receipts(id,staff_id,billing_month,storage_path,original_name,spent_on,description,amount,category,include_in_invoice)
 values(receipt,worker,'2099-05-01',worker::text||'/2099-05/'||receipt::text||'.jpg','r.jpg','2099-05-02','クリックポスト',240,'配送費',true);
 if has_table_privilege('authenticated','app.invoice_receipt_ai_reads','SELECT') or has_function_privilege('authenticated','app.claim_invoice_receipt_ai_read(uuid,text,uuid)','EXECUTE')
  or has_function_privilege('anon','app.claim_invoice_receipt_ai_read(uuid,text,uuid)','EXECUTE') then raise exception 'Client can bypass Edge Function'; end if;
 if not has_table_privilege('service_role','app.invoice_receipts','SELECT') then raise exception 'Edge Function cannot read receipts'; end if;
 result:=app.claim_invoice_receipt_ai_read(receipt,repeat('a',64),actor);
 if result->>'claim' is null then raise exception 'First read not claimed'; end if;
 if not coalesce((app.claim_invoice_receipt_ai_read(receipt,repeat('a',64),actor)->>'wait')::boolean,false) then raise exception 'Duplicate read permitted'; end if;
 update app.invoice_receipt_ai_reads set state='ready',reading='{"amount":240}' where receipt_id=receipt;
 result:=app.claim_invoice_receipt_ai_read(receipt,repeat('a',64),actor);
 if not coalesce((result->>'cached')::boolean,false) or (result->'reading'->>'amount')<>'240' then raise exception 'Cached reading not reused'; end if;
 result:=app.claim_invoice_receipt_ai_read(receipt,repeat('b',64),actor);
 if result->>'claim' is null then raise exception 'Changed photo not re-read'; end if;
 if (select reading from app.invoice_receipt_ai_reads where receipt_id=receipt) is not null then raise exception 'Old reading kept for a new photo'; end if;
 delete from app.invoice_receipts where id=receipt;
 if exists(select 1 from app.invoice_receipt_ai_reads where receipt_id=receipt) then raise exception 'Reading kept after receipt deleted'; end if;
end $$;
rollback;
