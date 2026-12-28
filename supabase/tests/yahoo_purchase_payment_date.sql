-- 2026-12-29：ヤフオクの仕入れリストの購入日が支払い日になり、未払い・登録済み・ほかの仕入先は変わらないことを確かめる。
begin;
do $test$
declare aa uuid; today date := (now() at time zone 'Asia/Tokyo')::date; won date := (now() at time zone 'Asia/Tokyo')::date-3;
  d app.marketplace_purchase_drafts%rowtype; r jsonb; item uuid; item_sku text;
  buy jsonb := jsonb_build_object('marketplace_item_id','t900000001','marketplace_url','https://auctions.yahoo.co.jp/jp/auction/t900000001','title','テスト機','purchased_at',won,'cost_amount',12345);
begin
 select id into aa from app.staff where code='AA';
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=aa limit 1),true);
 set local role authenticated;

 -- 未払い：落札日のまま。支払い日は空。
 r := app.marketplace_purchase_import('ヤフオク','ヤフオク1',jsonb_build_array(buy));
 select * into d from app.marketplace_purchase_drafts where marketplace_item_id='t900000001';
 if (r->>'inserted')::int<>1 or d.purchased_at<>won or d.paid_on is not null then raise exception 'unpaid draft: % %',r,row_to_json(d); end if;

 -- 支払い画面を読んだら、その日になる。
 perform app.record_purchase_payment('ヤフオク','t900000001','other',null,'PayPayクレジット');
 select * into d from app.marketplace_purchase_drafts where marketplace_item_id='t900000001';
 if d.purchased_at<>today or d.paid_on<>today then raise exception 'payment date not used: %',row_to_json(d); end if;

 -- 取り込みが落札日を送り直しても戻らない。ほかの欄は今までどおり新しくなる。
 r := app.extension_sync_purchase_drafts('ヤフオク','ヤフオク1',jsonb_build_array(buy||'{"title":"テスト機 改","cost_amount":13000}'));
 select * into d from app.marketplace_purchase_drafts where marketplace_item_id='t900000001';
 if (r->>'refreshed')::int<>1 or d.purchased_at<>today or d.title<>'テスト機 改' or d.cost_amount<>13000 then raise exception 'payment date was undone: % %',r,row_to_json(d); end if;

 -- 取り込みより先に支払っていても支払い日になる。
 perform app.record_purchase_payment('ヤフオク','t900000002','other',null,'PayPayクレジット');
 perform app.marketplace_purchase_import('ヤフオク','ヤフオク1',jsonb_build_array(buy||'{"marketplace_item_id":"t900000002","marketplace_url":"https://auctions.yahoo.co.jp/jp/auction/t900000002"}'));
 select * into d from app.marketplace_purchase_drafts where marketplace_item_id='t900000002';
 if d.purchased_at<>today or d.paid_on<>today then raise exception 'earlier payment not used: %',row_to_json(d); end if;
 reset role;

 -- 日本時間の日付で決める（UTCでは前の日になる 0:30）。画面を開いただけの日より、最後に読んだ日を使う。
 insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,purchased_at)
  values('ヤフオク','t900000003','https://auctions.yahoo.co.jp/jp/auction/t900000003','ヤフオク1','テスト機','2026-12-20');
 insert into app.purchase_payment_observations(marketplace,marketplace_item_id,method,label,observed_at) values('ヤフオク','t900000003','other','PayPayクレジット','2026-12-21 23:50+09');
 update app.purchase_payment_observations set observed_at='2026-12-23 00:30+09' where marketplace_item_id='t900000003';
 select * into d from app.marketplace_purchase_drafts where marketplace_item_id='t900000003';
 if d.purchased_at<>'2026-12-23' then raise exception 'last JST day not used: %',row_to_json(d); end if;

 -- 落札より前に見た画面では、落札日より前にしない。
 insert into app.purchase_payment_observations(marketplace,marketplace_item_id,method,label,observed_at) values('ヤフオク','t900000004','other','PayPayクレジット','2026-12-18 10:00+09');
 insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,purchased_at)
  values('ヤフオク','t900000004','https://auctions.yahoo.co.jp/jp/auction/t900000004','ヤフオク1','テスト機','2026-12-20');
 if (select purchased_at from app.marketplace_purchase_drafts where marketplace_item_id='t900000004')<>'2026-12-20' then raise exception 'date before the win'; end if;

 -- 登録済み：あとから支払い画面を読んでも、控えの元の行・商品の購入日・SKU は変わらない。
 insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,purchased_at)
  values('ヤフオク','t900000005','https://auctions.yahoo.co.jp/jp/auction/t900000005','ヤフオク1','テスト機','2026-12-20') returning * into d;
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,marketplace_item_id,source_purchase_draft_id)
  values(990005,aa,'2026-12-20','テスト機',1000,'ヤフオク','t900000005',d.id) returning id,sku into item,item_sku;
 select * into d from app.marketplace_purchase_drafts where id=d.id;
 if d.state<>'registered' then raise exception 'fixture not registered: %',row_to_json(d); end if;
 perform app.record_purchase_payment('ヤフオク','t900000005','other',null,'PayPayクレジット');
 if (select purchased_at from app.marketplace_purchase_drafts where id=d.id)<>'2026-12-20' or (select paid_on from app.marketplace_purchase_drafts where id=d.id) is not null
  or not exists(select 1 from app.items where id=item and purchased_at='2026-12-20' and sku=item_sku) then raise exception 'registered item was changed'; end if;

 -- ほかの仕入先は変わらない。
 insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,purchased_at)
  values('ヤフフリ','z900000001','https://paypayfleamarket.yahoo.co.jp/item/z900000001','Yahoo!フリマ1','テスト機','2026-12-20');
 perform app.record_purchase_payment('ヤフフリ','z900000001','other',null,'PayPayクレジット');
 select * into d from app.marketplace_purchase_drafts where marketplace_item_id='z900000001';
 if d.purchased_at<>'2026-12-20' or d.paid_on is not null then raise exception 'other marketplace was changed: %',row_to_json(d); end if;
end $test$;
rollback;
