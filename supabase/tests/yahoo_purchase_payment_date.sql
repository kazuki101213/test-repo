-- 2026-12-29：ヤフオクの仕入れリストの購入日が支払い日だけになり、分からなければ空のまま登録を止めることを確かめる。
begin;
do $test$
declare aa uuid; today date := (now() at time zone 'Asia/Tokyo')::date; won date := (now() at time zone 'Asia/Tokyo')::date-3;
  d app.marketplace_purchase_drafts%rowtype; r jsonb; item uuid; item_sku text;
  buy jsonb := jsonb_build_object('marketplace_item_id','t900000001','marketplace_url','https://auctions.yahoo.co.jp/jp/auction/t900000001','title','テスト機','purchased_at',won,'cost_amount',12345);
begin
 select id into aa from app.staff where code='AA';
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=aa limit 1),true);
 set local role authenticated;

 -- 未払い：仕入れリストに出るが、購入日は空。落札日は別の欄に残る。
 r := app.marketplace_purchase_import('ヤフオク','ヤフオク1',jsonb_build_array(buy));
 select * into d from app.marketplace_purchase_drafts where marketplace_item_id='t900000001' and state='draft';
 if (r->>'inserted')::int<>1 or d.id is null or d.purchased_at is not null or d.won_on<>won then raise exception 'unpaid draft: % %',r,row_to_json(d); end if;
 -- 読み直しの対象にはならず、取り込み直しても落札日は入らない。ほかの欄は新しくなる。
 if not (app.marketplace_purchase_context('ヤフオク')->'knownIds' ? 't900000001') then raise exception 'unpaid draft must stay known'; end if;
 r := app.extension_sync_purchase_drafts('ヤフオク','ヤフオク1',jsonb_build_array(buy||'{"title":"テスト機 改","cost_amount":13000}'));
 select * into d from app.marketplace_purchase_drafts where marketplace_item_id='t900000001';
 if (r->>'refreshed')::int<>1 or d.purchased_at is not null or d.title<>'テスト機 改' or d.cost_amount<>13000 then raise exception 'won date came back: % %',r,row_to_json(d); end if;
 -- 追跡番号の巡回には今までどおり入る。
 if not exists(select 1 from jsonb_array_elements(app.marketplace_tracking_candidates('ヤフオク')->'drafts') x where x->>'itemId'='t900000001' and x->>'purchasedAt'=won::text) then raise exception 'unpaid draft left tracking'; end if;

 -- 購入日が空のままでは、在庫にも予備にも登録できない。
 begin
  insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,marketplace_item_id,source_purchase_draft_id)
   values(990001,aa,null,'テスト機',1000,'ヤフオク','t900000001',d.id);
  raise exception 'item without a date was registered';
 exception when invalid_parameter_value then if sqlerrm not like '購入日%' then raise; end if; end;
 begin
  perform app.register_purchase_draft_spare(d.id,jsonb_build_object('owner_staff_id',aa,'title','リモコン','cost_amount','1000','purchased_at',''));
  raise exception 'spare without a date was registered';
 exception when invalid_parameter_value then if sqlerrm not like '購入日%' then raise; end if; end;

 -- 支払い画面を読んだら、その日になる。取り込みが落札日を送り直しても戻らない。
 perform app.record_purchase_payment('ヤフオク','t900000001','other',null,'PayPayクレジット');
 perform app.extension_sync_purchase_drafts('ヤフオク','ヤフオク1',jsonb_build_array(buy));
 select * into d from app.marketplace_purchase_drafts where marketplace_item_id='t900000001';
 if d.purchased_at<>today or d.purchased_at is null or d.won_on<>won then raise exception 'payment date not used: %',row_to_json(d); end if;

 -- 取り込みより先に支払っていても支払い日になる。
 perform app.record_purchase_payment('ヤフオク','t900000002','other',null,'PayPayクレジット');
 perform app.marketplace_purchase_import('ヤフオク','ヤフオク1',jsonb_build_array(buy||'{"marketplace_item_id":"t900000002","marketplace_url":"https://auctions.yahoo.co.jp/jp/auction/t900000002"}'));
 if (select purchased_at from app.marketplace_purchase_drafts where marketplace_item_id='t900000002') is distinct from today then raise exception 'earlier payment not used'; end if;
 reset role;

 -- 手で直した仕入れリストの購入日は、取り込み直しでは変わらない。
 update app.marketplace_purchase_drafts set purchased_at=today-1 where marketplace_item_id='t900000002';
 perform app.extension_sync_purchase_drafts('ヤフオク','ヤフオク1',jsonb_build_array(buy||'{"marketplace_item_id":"t900000002","marketplace_url":"https://auctions.yahoo.co.jp/jp/auction/t900000002"}'));
 if (select purchased_at from app.marketplace_purchase_drafts where marketplace_item_id='t900000002') is distinct from today-1 then raise exception 'manual date was undone'; end if;

 -- 日本時間の日付で決める（UTCでは前の日になる 0:30）。最後に読んだ日を使う。
 insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,purchased_at)
  select 'ヤフオク',v,'https://auctions.yahoo.co.jp/jp/auction/'||v,'ヤフオク1','テスト機','2026-12-20' from unnest(array['t900000003','t900000005']) v;
 insert into app.purchase_payment_observations(marketplace,marketplace_item_id,method,label,observed_at) values('ヤフオク','t900000003','other','PayPayクレジット','2026-12-21 23:50+09');
 update app.purchase_payment_observations set observed_at='2026-12-23 00:30+09' where marketplace_item_id='t900000003';
 if (select purchased_at from app.marketplace_purchase_drafts where marketplace_item_id='t900000003') is distinct from '2026-12-23' then raise exception 'last JST day not used'; end if;

 -- 落札より前に見ただけの画面は、支払い日にしない。
 insert into app.purchase_payment_observations(marketplace,marketplace_item_id,method,label,observed_at)
  select 'ヤフオク',v,'other','PayPayクレジット','2026-12-18 10:00+09' from unnest(array['t900000004','t900000005']) v;
 insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,purchased_at)
  values('ヤフオク','t900000004','https://auctions.yahoo.co.jp/jp/auction/t900000004','ヤフオク1','テスト機','2026-12-20');
 if exists(select 1 from app.marketplace_purchase_drafts where marketplace_item_id in ('t900000004','t900000005') and purchased_at is not null) then raise exception 'date before the win'; end if;

 -- 支払い日を入れれば登録できる。登録後に支払い画面を読んでも、購入日・SKU は変わらない。
 select * into d from app.marketplace_purchase_drafts where marketplace_item_id='t900000005';
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,marketplace_item_id,source_purchase_draft_id)
  values(990005,aa,'2026-12-22','テスト機',1000,'ヤフオク','t900000005',d.id) returning id,sku into item,item_sku;
 select * into d from app.marketplace_purchase_drafts where id=d.id;
 if d.state<>'registered' then raise exception 'fixture not registered: %',row_to_json(d); end if;
 perform app.record_purchase_payment('ヤフオク','t900000005','other',null,'PayPayクレジット');
 if (select purchased_at from app.marketplace_purchase_drafts where id=d.id) is not null
  or not exists(select 1 from app.items where id=item and purchased_at='2026-12-22' and sku=item_sku) then raise exception 'registered item was changed'; end if;

 -- ほかの仕入先は今までどおり。
 insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,purchased_at)
  values('ヤフフリ','z900000001','https://paypayfleamarket.yahoo.co.jp/item/z900000001','Yahoo!フリマ1','テスト機','2026-12-20');
 perform app.record_purchase_payment('ヤフフリ','z900000001','other',null,'PayPayクレジット');
 select * into d from app.marketplace_purchase_drafts where marketplace_item_id='z900000001';
 if d.purchased_at is distinct from '2026-12-20' or d.won_on is not null then raise exception 'other marketplace was changed: %',row_to_json(d); end if;
end $test$;
rollback;
