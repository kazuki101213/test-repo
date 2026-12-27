-- 2026-12-27：買ったあとの画面の控え（Yahoo!ショッピング）と、「—」で登録したあとに届いた控えで空欄だけを埋めることを確かめる。
begin;
do $test$
declare aa uuid; paypay uuid; amex uuid; hint record; got uuid; d uuid; blank uuid; chosen uuid; old uuid; manual uuid;
begin
 select id into aa from app.staff where code='AA';
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=aa limit 1),true);
 insert into app.payment_cards(name) select n from unnest(array['PayPayカード','アメックスカード','PayPay残高']) n
  where not exists(select 1 from app.payment_cards c where c.name=n);
 select id into paypay from app.payment_cards where name='PayPayカード' and is_active limit 1;
 select id into amex from app.payment_cards where name='アメックスカード' and is_active limit 1;

 -- Yahoo!ショッピングの控えも残り、支払い方法が分かる。
 perform app.record_purchase_payment('Yahoo！ショッピング','test-store-90000001','other',null,'PayPayクレジット');
 select * into hint from app.purchase_payment_hint('Yahoo！ショッピング','test-store-90000001');
 if hint.card_id is distinct from paypay or hint.card_name<>'PayPayカード' then raise exception 'shopping hint: %',hint; end if;
 perform app.record_purchase_payment('Yahoo！ショッピング','test-store-90000002','balance',null,'PayPay残高');
 select * into hint from app.purchase_payment_hint('Yahoo！ショッピング','test-store-90000002');
 if hint.card_name is distinct from 'PayPay残高' then raise exception 'shopping balance hint: %',hint; end if;
 -- 対応の分からない控えは、控えだけ返して支払い方法は空。
 perform app.record_purchase_payment('ヤフオク','t900000009','other',null,'ゴールドクーポン');
 select * into hint from app.purchase_payment_hint('ヤフオク','t900000009');
 if hint.label is null or hint.card_id is not null or hint.card_name is not null then raise exception 'unknown payment must stay blank: %',hint; end if;

 -- 「—」で登録した商品は、あとから届いた控えで埋まる。選んだもの・前からのもの・手入力のものは変わらない。
 insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,purchased_at)
  select 'ヤフオク',v,'https://auctions.yahoo.co.jp/jp/auction/'||v,'ヤフオク1','テスト機',current_date from unnest(array['t900000001','t900000002','t900000003']) v;
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,marketplace_item_id,card_id,source_purchase_draft_id,created_at)
  values(990001,aa,current_date,'テスト機',1000,'ヤフオク','t900000001',null,(select id from app.marketplace_purchase_drafts where marketplace_item_id='t900000001'),'2027-01-05') returning id into blank;
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,marketplace_item_id,card_id,source_purchase_draft_id,created_at)
  values(990002,aa,current_date,'テスト機',1000,'ヤフオク','t900000002',amex,(select id from app.marketplace_purchase_drafts where marketplace_item_id='t900000002'),'2027-01-05') returning id into chosen;
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,marketplace_item_id,card_id,source_purchase_draft_id,created_at)
  values(990003,aa,current_date,'テスト機',1000,'ヤフオク','t900000003',null,(select id from app.marketplace_purchase_drafts where marketplace_item_id='t900000003'),'2026-12-20') returning id into old;
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,marketplace_item_id,card_id,created_at)
  values(990004,aa,current_date,'テスト機',1000,'ヤフオク','t900000004',null,'2027-01-05') returning id into manual;
 -- 対応の分からない控えでは埋めない
 perform app.record_purchase_payment('ヤフオク','t900000001','card','9998','クレジットカード 下4桁9998');
 if (select card_id from app.items where id=blank) is not null then raise exception 'unknown card must not fill'; end if;
 set local role authenticated;
 perform app.record_purchase_payment('ヤフオク',v,'other',null,'PayPayクレジット') from unnest(array['t900000001','t900000002','t900000003','t900000004']) v;
 reset role;
 if (select card_id from app.items where id=blank) is distinct from paypay then raise exception 'blank payment was not filled'; end if;
 if (select card_id from app.items where id=chosen) is distinct from amex then raise exception 'chosen payment was changed'; end if;
 if (select card_id from app.items where id=old) is not null then raise exception 'earlier item was changed'; end if;
 if (select card_id from app.items where id=manual) is not null then raise exception 'manual item was changed'; end if;
 -- 中で使う関数は画面から直接呼べない。
 set local role authenticated;
 begin perform app.purchase_payment_card('ヤフオク','t900000001'); raise exception 'purchase_payment_card must not be callable';
 exception when insufficient_privilege then null; end;
 reset role;
end $test$;
rollback;
