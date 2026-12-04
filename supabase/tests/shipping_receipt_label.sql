-- 2026-12-04 配送費の名前を「配送費（型番、通番号）」にそろえる決まり（照合のEdge関数が使う）。分からないものは決めない。
begin;
do $test$
declare worker uuid; other uuid; buyer uuid; p1 uuid; p2 uuid; r uuid; r2 uuid; label text; result jsonb; inv app.delivery_invoices; before_inv app.delivery_invoices;
begin
 select id into worker from app.staff where code='DD';
 select id into other from app.staff where code='II';
 select id into buyer from app.staff where code='AA';
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=buyer limit 1),true);
 insert into app.products(asin,model_no) values('B0SHIPL001','SHIP-AB100') returning id into p1;
 insert into app.products(asin,model_no) values('B0SHIPL002','SHIP-CD200') returning id into p2;
 insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,product_id,memo,tracking_no,marketplace_item_id)
 values(9811,buyer,worker,'2099-04-02','送料テスト1',1000,'ヤフオク','FBA',p1,'着払いです。','111122223333','x100000001'),
       (9812,buyer,worker,'2099-04-03','送料テスト2',1000,'ヤフオク','FBA',p2,'着払いです。','444455556666','x100000002'),
       (9813,buyer,worker,'2099-04-03','送料テスト3',1000,'ヤフオク','FBA',p2,null,'777788889999','m12345678901'),
       (9814,buyer,other,'2099-04-03','送料テスト4',1000,'ヤフオク','FBA',p1,'着払いです。','999900001111','x100000004');

 -- 型番に「、」があれば名前を決めない（照合で通番号を読めなくなるため）
 insert into app.products(asin,model_no) values('B0SHIPL003','SHIP、EF300') returning id into p1;
 insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,product_id,memo)
 values(9815,buyer,worker,'2099-04-03','送料テスト5',1000,'ヤフオク','FBA',p1,'着払いです。');
 if app.shipping_receipt_label(worker,null,'2099-04-05',1320,'9815') is not null then raise exception 'model with comma'; end if;
 select id into p1 from app.products where asin='B0SHIPL001';

 -- 1) 名前の中の通番号
 if app.shipping_receipt_label(worker,null,'2099-04-05',1320,'9811')<>'配送費（SHIP-AB100、9811）' then raise exception 'serial only'; end if;
 if app.shipping_receipt_label(worker,null,'2099-04-05',1320,'配送料(SHIP-XX、9811)')<>'配送費（SHIP-AB100、9811）' then raise exception 'reorder'; end if;
 if app.shipping_receipt_label(worker,null,'2099-04-05',1320,'9814') is not null then raise exception 'other staff serial'; end if;
 foreach label in array array['SHIP-ZW9811','送料9811円','¥9811','円9811','〒123-9811','9811-001'] loop
  if app.shipping_receipt_label(worker,null,'2099-04-05',1320,label) is not null then raise exception 'not a serial: %',label; end if;
 end loop;
 if app.shipping_receipt_label(worker,null,'2099-04-05',9811,'9811') is not null then raise exception 'amount taken as serial'; end if;
 if app.shipping_receipt_label(worker,null,'2099-09-01',1320,'9811') is not null then raise exception 'serial outside date window'; end if;

 -- 2) 写真の番号（伝票番号・注文番号）と品物の追跡番号・商品ID（着払いのメモがなくてもよい）
 if app.shipping_receipt_label(worker,null,'2099-04-05',1320,'着払い',array['7777-8888-9999'])<>'配送費（SHIP-CD200、9813）' then raise exception 'tracking number'; end if;
 if app.shipping_receipt_label(worker,null,'2099-04-05',1320,'着払い',array['M12345678901'])<>'配送費（SHIP-CD200、9813）' then raise exception 'order number'; end if;
 if app.shipping_receipt_label(worker,null,'2099-04-05',1320,'着払い',array['999900001111']) is not null then raise exception 'other staff tracking'; end if;
 if app.shipping_receipt_label(worker,null,'2099-04-05',1320,'着払い',array['111122223333','444455556666']) is not null then raise exception 'two items must stay unknown'; end if;
 if app.shipping_receipt_label(worker,null,'2099-04-05',1320,'着払い',array['1234567']) is not null then raise exception 'short number'; end if;

 -- 3) 型番＋着払いのメモ（SHIP-CD200 は着払いのメモが 9812 だけ）
 if app.shipping_receipt_label(worker,null,'2099-04-05',1320,'SHIP CD200 着払い')<>'配送費（SHIP-CD200、9812）' then raise exception 'single cod model'; end if;
 if app.shipping_receipt_label(worker,null,'2099-04-01',1320,'SHIP-CD200') is not null then raise exception 'purchase after payment'; end if;
 if app.shipping_receipt_label(worker,null,'2099-04-05',1320,'リモコン　クリックポスト') is not null then raise exception 'unknown must stay'; end if;

 -- 照合からの直し：請求書の控えの立替明細も同じ名前になり、版・合計・納品の明細は変わらず、承認時の照合が通る
 insert into app.delivery_invoice_profiles(staff_id,details,enabled,unit_price,tax_percent)
 values(worker,'{"issuer_name":"送料名検証","recipient":"宛先","bank":"銀行"}',true,500,10)
 on conflict(staff_id) do update set enabled=true;
 r:=gen_random_uuid(); r2:=gen_random_uuid();
 insert into app.invoice_receipts(id,staff_id,billing_month,storage_path,original_name,spent_on,description,amount,category,include_in_invoice)
 values(r,worker,'2099-04-01',worker::text||'/2099-04/'||r::text||'.jpg','a.jpg','2099-04-05','9811',1320,'配送費',true),
       (r2,worker,'2099-04-01',worker::text||'/2099-04/'||r2::text||'.jpg','b.jpg','2099-04-06','着払い',1660,'配送費',true);
 perform app.submit_invoice_documents(worker,'2099-04-01',true,true,'2099-05-01','[]','',null);
 select * into before_inv from app.delivery_invoices where staff_id=worker and billing_month='2099-04-01';
 result:=app.apply_shipping_receipt_labels(worker,'2099-04-01',jsonb_build_array(
   jsonb_build_object('id',r,'numbers','[]'::jsonb),
   jsonb_build_object('id',r2,'numbers',jsonb_build_array('7777-8888-9999')),
   jsonb_build_object('id','not-a-uuid')));
 if jsonb_array_length(result)<>2 then raise exception 'apply result: %',result; end if;
 if (select description from app.invoice_receipts where id=r)<>'配送費（SHIP-AB100、9811）'
  or (select description from app.invoice_receipts where id=r2)<>'配送費（SHIP-CD200、9813）' then raise exception 'receipts not renamed'; end if;
 select * into inv from app.delivery_invoices where id=before_inv.id;
 if inv.snapshot->'receipt_lines' is distinct from app.invoice_receipt_lines(worker,'2099-04-01') then raise exception 'snapshot not refreshed'; end if;
 if inv.version<>before_inv.version or inv.total<>before_inv.total or inv.updated_at<>before_inv.updated_at
  or (inv.snapshot-'receipt_lines') is distinct from (before_inv.snapshot-'receipt_lines') then raise exception 'invoice recalculated: % / %',to_jsonb(before_inv),to_jsonb(inv); end if;
 if current_setting('app.shipping_label_refresh',true)='on' then raise exception 'flag left on'; end if;
 -- 2回目は何もしない
 if jsonb_array_length(app.apply_shipping_receipt_labels(worker,'2099-04-01',jsonb_build_array(jsonb_build_object('id',r))))<>0 then raise exception 'second run changed'; end if;
 -- ふつうの更新は今までどおり作り直される（版が上がる）
 update app.delivery_invoices set note='確認' where id=inv.id;
 if (select version from app.delivery_invoices where id=inv.id)<>inv.version+1 then raise exception 'normal update must still refill'; end if;

 -- 一般の利用者は呼べない
 if has_function_privilege('authenticated','app.shipping_receipt_label(uuid,uuid,date,bigint,text,text[])','execute')
  or has_function_privilege('authenticated','app.apply_shipping_receipt_labels(uuid,date,jsonb)','execute') then raise exception 'functions exposed'; end if;
end $test$;
rollback;
