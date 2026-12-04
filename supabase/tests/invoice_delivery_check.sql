-- 2026-12-04 請求書の納品の個数と、着払いの品物の送料の請求漏れを確かめる関数。
begin;
do $test$
declare worker uuid; buyer uuid; p1 uuid; r uuid; result jsonb;
begin
 select id into worker from app.staff where code='DD';
 select id into buyer from app.staff where code='AA';
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=buyer limit 1),true);
 insert into app.products(asin,model_no) values('B0DLVCHK01','DLV-CHK100') returning id into p1;
 insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,product_id,memo,packed_on)
 values(9821,buyer,worker,'2099-03-28','納品確認1',1000,'ヤフオク','FBA',p1,'着払いです。','2099-04-03'),
       (9822,buyer,worker,'2099-03-29','納品確認2',1000,'ヤフオク','FBA',p1,null,'2099-04-04');
 insert into app.delivery_invoice_profiles(staff_id,details,enabled,unit_price,tax_percent)
 values(worker,'{"issuer_name":"納品確認","recipient":"宛先","bank":"銀行"}',true,500,10)
 on conflict(staff_id) do update set enabled=true,unit_price=500;
 perform app.submit_invoice_documents(worker,'2099-04-01',true,false,'2099-05-01','[]','',null);
 result:=app.invoice_delivery_check(worker,'2099-04-01');
 if (result->>'invoice_count')::int<>2 or (result->>'now_count')::int<>2 or jsonb_array_length(result->'missing')<>0 then raise exception 'counts: %',result; end if;
 if jsonb_array_length(result->'cod_without_shipping')<>1 or (result->'cod_without_shipping'->0->>'lot_seq')::int<>9821 then raise exception 'cod: %',result; end if;
 -- 型番の中の数字で通番号が書かれているように見えても、請求済みとはみなさない
 r:=gen_random_uuid();
 insert into app.invoice_receipts(id,staff_id,billing_month,storage_path,original_name,spent_on,description,amount,category,include_in_invoice)
 values(r,worker,'2099-03-01',worker::text||'/2099-03/'||r::text||'.jpg','z.jpg','2099-03-30','配送費（DLV-9821、9999）',1320,'配送費',true);
 if jsonb_array_length(app.invoice_delivery_check(worker,'2099-04-01')->'cod_without_shipping')<>1 then raise exception 'model digits counted as serial'; end if;
 -- 配送費の明細があれば請求漏れではない（別の月でもよい）
 r:=gen_random_uuid();
 insert into app.invoice_receipts(id,staff_id,billing_month,storage_path,original_name,spent_on,description,amount,category,include_in_invoice)
 values(r,worker,'2099-03-01',worker::text||'/2099-03/'||r::text||'.jpg','a.jpg','2099-03-30','配送費（DLV-CHK100、9821）',1320,'配送費',true);
 if jsonb_array_length(app.invoice_delivery_check(worker,'2099-04-01')->'cod_without_shipping')<>0 then raise exception 'claimed shipping still flagged'; end if;
 -- 提出のあとに納品が増えたら個数が違う
 insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,product_id,packed_on)
 values(9823,buyer,worker,'2099-03-30','納品確認3',1000,'ヤフオク','FBA',p1,'2099-04-10');
 result:=app.invoice_delivery_check(worker,'2099-04-01');
 if (result->>'now_count')::int<>3 or jsonb_array_length(result->'missing')<>1 then raise exception 'missing: %',result; end if;
 if (app.invoice_delivery_check(worker,'2099-06-01')->>'invoice')::boolean then raise exception 'no invoice month'; end if;
 if has_function_privilege('authenticated','app.invoice_delivery_check(uuid,date)','execute') then raise exception 'exposed'; end if;
end $test$;
rollback;
