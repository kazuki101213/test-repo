\set ON_ERROR_STOP on
-- 2026-12-04 同じ領収書を別の請求月に二重登録できないこと。CI用の使い捨てデータのみ。
begin;
do $test$
declare worker uuid; buyer uuid; r1 uuid; r2 uuid; r3 uuid; failed boolean;
begin
 select id into worker from app.staff where code='DD';
 select id into buyer from app.staff where code='AA';
 insert into app.delivery_invoice_profiles(staff_id,details,enabled,unit_price,tax_percent)
 values(worker,'{"issuer_name":"二重検証"}',true,500,10) on conflict(staff_id) do nothing;
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=buyer limit 1),true);
 insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel)
 values(9411,buyer,worker,'2099-10-10','dup1',1000,'ヤフオク','FBA'),(9483,buyer,worker,'2099-10-10','dup2',1000,'ヤフオク','FBA');
 insert into app.invoice_receipts(staff_id,billing_month,storage_path,original_name,document_type,mime_type,spent_on,description,amount,category,include_in_invoice)
 values(worker,'2099-10-01',worker||'/2099-10/'||gen_random_uuid()||'.jpg','a.jpg','receipt_photo','image/jpeg','2099-10-19','配送費（BD-UT2200、9411）',1440,'配送費',true) returning id into r1;
 -- 別の月に同じ日付・金額・区分・通番号 → 止める
 failed:=false;
 begin
  insert into app.invoice_receipts(staff_id,billing_month,storage_path,original_name,document_type,mime_type,spent_on,description,amount,category,include_in_invoice)
  values(worker,'2099-11-01',worker||'/2099-11/'||gen_random_uuid()||'.jpg','b.jpg','receipt_photo','image/jpeg','2099-10-19','配送費（BD-NT220、9411）',1440,'配送費',true);
 exception when unique_violation then failed:=true;
  if sqlerrm not like '%2099年10月分%' then raise exception 'message %',sqlerrm; end if;
 end;
 if not failed then raise exception 'duplicate in another month was saved'; end if;
 -- 通番号がない名前でも、日付・金額・区分が同じなら止める
 failed:=false;
 begin
  insert into app.invoice_receipts(staff_id,billing_month,storage_path,original_name,document_type,mime_type,spent_on,description,amount,category,include_in_invoice)
  values(worker,'2099-11-01',worker||'/2099-11/'||gen_random_uuid()||'.jpg','c.jpg','receipt_photo','image/jpeg','2099-10-19','送料',1440,'配送費',true);
 exception when unique_violation then failed:=true; end;
 if not failed then raise exception 'duplicate without serial was saved'; end if;
 -- 通番号が両方あって違えば、別の品物の送料なので止めない
 insert into app.invoice_receipts(staff_id,billing_month,storage_path,original_name,document_type,mime_type,spent_on,description,amount,category,include_in_invoice)
 values(worker,'2099-11-01',worker||'/2099-11/'||gen_random_uuid()||'.jpg','d.jpg','receipt_photo','image/jpeg','2099-10-19','配送費（BDZ-ZW1500、9483）',1440,'配送費',true) returning id into r2;
 -- 同じ月の中の同じ日・同じ金額は止めない（クリックポストを2通など）
 insert into app.invoice_receipts(staff_id,billing_month,storage_path,original_name,document_type,mime_type,spent_on,description,amount,category,include_in_invoice)
 values(worker,'2099-10-01',worker||'/2099-10/'||gen_random_uuid()||'.jpg','e.jpg','receipt_photo','image/jpeg','2099-10-25','クリックポスト',240,'配送費',true),
       (worker,'2099-10-01',worker||'/2099-10/'||gen_random_uuid()||'.jpg','e2.jpg','receipt_photo','image/jpeg','2099-10-25','クリックポスト',240,'配送費',true);
 -- 区分が違えば止めない
 insert into app.invoice_receipts(staff_id,billing_month,storage_path,original_name,document_type,mime_type,spent_on,description,amount,category,include_in_invoice)
 values(worker,'2099-11-01',worker||'/2099-11/'||gen_random_uuid()||'.jpg','f.jpg','receipt_photo','image/jpeg','2099-10-19','テープ',1440,'梱包資材費',true);
 -- 請求から外したものは数えない
 update app.invoice_receipts set include_in_invoice=false where id=r1;
 insert into app.invoice_receipts(staff_id,billing_month,storage_path,original_name,document_type,mime_type,spent_on,description,amount,category,include_in_invoice)
 values(worker,'2099-11-01',worker||'/2099-11/'||gen_random_uuid()||'.jpg','g.jpg','receipt_photo','image/jpeg','2099-10-19','配送費（BD-UT2200、9411）',1440,'配送費',true);
 -- 外したものを請求に戻すと二重になるので止める
 failed:=false;
 begin update app.invoice_receipts set include_in_invoice=true where id=r1;
 exception when unique_violation then failed:=true; end;
 if not failed then raise exception 're-including a duplicate was allowed'; end if;
 -- 名前だけの変更は止めない
 update app.invoice_receipts set description='配送費（BDZ-ZW1500、9483）' where id=r2;
 -- 関係ない4桁の数字（品物にない番号）は通番号と見なさず、同じ領収書として止める
 failed:=false;
 begin
  insert into app.invoice_receipts(staff_id,billing_month,storage_path,original_name,document_type,mime_type,spent_on,description,amount,category,include_in_invoice)
  values(worker,'2099-12-01',worker||'/2099-12/'||gen_random_uuid()||'.jpg','h.jpg','receipt_photo','image/jpeg','2099-10-19','配送費 伝票7777',1440,'配送費',true);
 exception when unique_violation then failed:=true; end;
 if not failed then raise exception 'unrelated 4-digit number let a duplicate through'; end if;
 -- 日付や金額を直して同じ領収書になるときも止める
 insert into app.invoice_receipts(staff_id,billing_month,storage_path,original_name,document_type,mime_type,spent_on,description,amount,category,include_in_invoice)
 values(worker,'2099-12-01',worker||'/2099-12/'||gen_random_uuid()||'.jpg','i.jpg','receipt_photo','image/jpeg','2099-10-20','送料',1440,'配送費',true) returning id into r3;
 failed:=false;
 begin update app.invoice_receipts set spent_on='2099-10-19' where id=r3;
 exception when unique_violation then failed:=true; end;
 if not failed then raise exception 'changing the date into a duplicate was allowed'; end if;
 -- 金額を直して同じ領収書になるときも止める
 update app.invoice_receipts set spent_on='2099-10-19',amount=1441 where id=r3;
 failed:=false;
 begin update app.invoice_receipts set amount=1440 where id=r3;
 exception when unique_violation then failed:=true; end;
 if not failed then raise exception 'changing the amount into a duplicate was allowed'; end if;
 if app.staff_receipt_serials(worker,'配送費（X、9411）7777')<>array[9411] then raise exception 'staff serials'; end if;
 if app.receipt_serials('配送費（BDZ-ZW1500、2483）・2411')<>array[2411,2483] then raise exception 'serials'; end if;
end $test$;
rollback;
