-- 2026-12-27：購入日の無い行（一覧だけを読んだ途中の行）は仕入れリストに入れず、次の取り込みで取引画面から埋まることを確かめる。
begin;
do $test$
declare aa uuid; today date := (now() at time zone 'Asia/Tokyo')::date; r app.marketplace_purchase_drafts%rowtype; result jsonb; ctx jsonb;
  half jsonb := jsonb_build_object('marketplace_item_id','z900000001','marketplace_url','https://paypayfleamarket-sec.yahoo.co.jp/item/z900000001/trade/buyer','title','テスト機 2026年12月26日 19:05 出品者の発送待ち','purchased_at',null,'cost_amount',null);
  good jsonb := jsonb_build_object('marketplace_item_id','z900000001','marketplace_url','https://paypayfleamarket.yahoo.co.jp/item/z900000001','title','テスト機','purchased_at',today,'cost_amount',12345);
begin
 select id into aa from app.staff where code='AA';
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=aa limit 1),true);
 set local role authenticated;

 -- 途中の行だけなら何も入らず、次の取り込みで読み直す対象に残る。
 result := app.extension_sync_purchase_drafts('ヤフフリ','Yahoo!フリマ2',jsonb_build_array(half));
 if (result->>'inserted')::int<>0 or (result->>'undated')::int<>1 then raise exception 'undated row was accepted: %',result; end if;
 if exists(select 1 from app.marketplace_purchase_drafts where marketplace_item_id='z900000001') then raise exception 'undated draft was stored'; end if;
 ctx := app.marketplace_purchase_context('ヤフフリ');
 if ctx->'knownIds' ? 'z900000001' then raise exception 'skipped purchase must stay unknown'; end if;

 -- 金額だけ分かっても購入日が無ければ入れない。空文字・形の違う日付も同じ。
 result := app.extension_sync_purchase_drafts('ヤフフリ','Yahoo!フリマ2',jsonb_build_array(half||'{"cost_amount":500}',half||'{"purchased_at":""}',half||'{"purchased_at":"12/26"}'));
 if (result->>'inserted')::int<>0 or (result->>'undated')::int<>3 then raise exception 'undated row was accepted: %',result; end if;

 -- 正しい取り込みは今までどおり入る。購入日があれば金額不明でも入る。
 result := app.marketplace_purchase_import('ヤフフリ','Yahoo!フリマ2',jsonb_build_array(good));
 if (result->>'inserted')::int<>1 then raise exception 'dated import failed: %',result; end if;
 result := app.extension_sync_purchase_drafts('ヤフフリ','Yahoo!フリマ2',jsonb_build_array(good||'{"marketplace_item_id":"z900000002","marketplace_url":"https://paypayfleamarket.yahoo.co.jp/item/z900000002","cost_amount":null}'));
 if (result->>'inserted')::int<>1 then raise exception 'unknown price must still be stored: %',result; end if;

 -- 途中の行が後から来ても、正しい商品名・URLを上書きしない。
 result := app.extension_sync_purchase_drafts('ヤフフリ','Yahoo!フリマ2',jsonb_build_array(half));
 select * into r from app.marketplace_purchase_drafts where marketplace_item_id='z900000001';
 if r.title<>'テスト機' or r.purchased_at<>today or r.cost_amount<>12345 or r.marketplace_url like '%-sec.%' then raise exception 'good draft was overwritten: %',row_to_json(r); end if;
 reset role;

 -- すでに空欄で入った行（12/27の3件と同じ形）は、次の取り込みで商品名・購入日・金額が埋まる。
 insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title)
  values('ヤフフリ','z900000003','https://paypayfleamarket-sec.yahoo.co.jp/item/z900000003/trade/buyer','Yahoo!フリマ2','テスト機 2026年12月26日 19:05 出品者の発送待ち');
 set local role authenticated;
 ctx := app.marketplace_purchase_context('ヤフフリ');
 if ctx->'knownIds' ? 'z900000003' then raise exception 'empty draft must be read again'; end if;
 result := app.marketplace_purchase_import('ヤフフリ','Yahoo!フリマ2',jsonb_build_array(good||'{"marketplace_item_id":"z900000003","marketplace_url":"https://paypayfleamarket.yahoo.co.jp/item/z900000003"}'));
 if (result->>'refreshed')::int<>1 then raise exception 'empty draft was not refilled: %',result; end if;
 select * into r from app.marketplace_purchase_drafts where marketplace_item_id='z900000003';
 if r.title<>'テスト機' or r.purchased_at<>today or r.cost_amount<>12345 then raise exception 'empty draft was not refilled: %',row_to_json(r); end if;
 reset role;
end $test$;
rollback;
