-- 2026-12-03：仕入れリストの型番は、商品名→説明文の順で探す。付属品は説明文から探さない。
-- 同じ型番・同じ金額が複数行なら型番と金額だけ埋める。商品マスタに後から入った型番でも探し直す。
begin;
do $test$
declare aa uuid; today date := (now() at time zone 'Asia/Tokyo')::date; r record;
  row_of jsonb; result jsonb;
begin
 select id into aa from app.staff where code='AA';
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=aa limit 1),true);
 insert into app.products(asin, model_no, list_price, payout_estimate) values
  ('BZZTEST001','ZZTEST-BRT1060',33980,30154),
  ('BZZTEST002','ZZDUP-100',20000,17000),('BZZTEST003','ZZDUP-100',20000,17000),
  ('BZZTEST004','ZZDIFF-100',20000,17000),('BZZTEST005','ZZDIFF-100',25000,21000);
 set local role authenticated;
 row_of := jsonb_build_object('purchased_at',today,'cost_amount',1000);
 result := app.extension_sync_purchase_drafts('メルカリ','fixture',jsonb_build_array(
  row_of||jsonb_build_object('marketplace_item_id','zzt-desc','marketplace_url','https://jp.mercari.com/item/zzt-desc','title','おうちクラウド テスト本体','description','【商品詳細】・型番：ZZTEST-BRT1060'),
  row_of||jsonb_build_object('marketplace_item_id','zzt-nodesc','marketplace_url','https://jp.mercari.com/item/zzt-nodesc','title','おうちクラウド テスト本体'),
  row_of||jsonb_build_object('marketplace_item_id','zzt-remote','marketplace_url','https://jp.mercari.com/item/zzt-remote','title','テスト 純正リモコン','description','対応機種 ZZTEST-BRT1060'),
  row_of||jsonb_build_object('marketplace_item_id','zzt-wide','marketplace_url','https://jp.mercari.com/item/zzt-wide','title','ＺＺＴＥＳＴ－ＢＲＴ１０６０ 本体'),
  row_of||jsonb_build_object('marketplace_item_id','zzt-dup','marketplace_url','https://jp.mercari.com/item/zzt-dup','title','ZZDUP-100 本体'),
  row_of||jsonb_build_object('marketplace_item_id','zzt-diff','marketplace_url','https://jp.mercari.com/item/zzt-diff','title','ZZDIFF-100 本体'),
  row_of||jsonb_build_object('marketplace_item_id','zzt-compat','marketplace_url','https://jp.mercari.com/item/zzt-compat','title','レコーダー 本体','description','ZZTEST-BRT1060 の後継機です。ZZDIFF-100 にも対応'),
  row_of||jsonb_build_object('marketplace_item_id','zzt-label','marketplace_url','https://jp.mercari.com/item/zzt-label','title','レコーダー 本体','description',E'型番：ZZTEST-BRT1060\n比較：ZZDIFF-100 より新しい'),
  row_of||jsonb_build_object('marketplace_item_id','zzt-late','marketplace_url','https://jp.mercari.com/item/zzt-late','title','本体のみ','description','型番 ZZLATE-900')),false);
 if (result->>'inserted')::int<>9 then raise exception 'fixture drafts were not inserted: %',result; end if;
 reset role;

 select * into r from app.marketplace_purchase_drafts where marketplace_item_id='zzt-desc';
 if r.model_no is distinct from 'ZZTEST-BRT1060' or r.planned_price is distinct from 33980 or r.planned_payout is distinct from 30154 or r.product_id is null or r.description_checked_at is null
 then raise exception 'model in the description was not used: %',row_to_json(r); end if;
 select * into r from app.marketplace_purchase_drafts where marketplace_item_id='zzt-nodesc';
 if r.model_no is not null or r.description_checked_at is not null
   or not app.purchase_draft_needs_model_check(r.marketplace::text,r.state,r.model_no,r.title,r.description_checked_at)
 then raise exception 'unread description must be read again: %',row_to_json(r); end if;
 select * into r from app.marketplace_purchase_drafts where marketplace_item_id='zzt-remote';
 if r.model_no is not null or r.planned_price is not null
   or app.purchase_draft_needs_model_check(r.marketplace::text,r.state,r.model_no,r.title,r.description_checked_at)
 then raise exception 'remote must not take the body model from its description: %',row_to_json(r); end if;
 select * into r from app.marketplace_purchase_drafts where marketplace_item_id='zzt-wide';
 if r.model_no is distinct from 'ZZTEST-BRT1060' then raise exception 'full-width title was not matched: %',row_to_json(r); end if;
 select * into r from app.marketplace_purchase_drafts where marketplace_item_id='zzt-dup';
 if r.model_no is distinct from 'ZZDUP-100' or r.planned_price is distinct from 20000 or r.planned_payout is distinct from 17000 or r.product_id is not null
 then raise exception 'same model and price rows must fill model and price: %',row_to_json(r); end if;
 select * into r from app.marketplace_purchase_drafts where marketplace_item_id='zzt-diff';
 if r.model_no is not null or r.planned_price is not null then raise exception 'different prices must stay unidentified: %',row_to_json(r); end if;
 select * into r from app.marketplace_purchase_drafts where marketplace_item_id='zzt-compat';
 if r.model_no is not null then raise exception 'description with two models must stay unidentified: %',row_to_json(r); end if;
 select * into r from app.marketplace_purchase_drafts where marketplace_item_id='zzt-label';
 if r.model_no is distinct from 'ZZTEST-BRT1060' then raise exception 'labeled model line must win: %',row_to_json(r); end if;
 select * into r from app.marketplace_purchase_drafts where marketplace_item_id='zzt-late';
 if r.model_no is not null then raise exception 'unknown model must stay empty: %',row_to_json(r); end if;

 -- 商品マスタに後から型番が入ったら探し直す（説明文に書かれた型番でも）。
 insert into app.products(asin, model_no, list_price, payout_estimate) values ('BZZTEST006','ZZLATE-900',15000,12000);
 select * into r from app.marketplace_purchase_drafts where marketplace_item_id='zzt-late';
 if r.model_no is distinct from 'ZZLATE-900' or r.planned_price is distinct from 15000 then raise exception 'later product was not rematched: %',row_to_json(r); end if;

 -- 拡張機能が説明文を読むかの判定
 set local role authenticated;
 if (app.purchase_title_identifies_model('ZZTEST-BRT1060 本体')->>'identified')::boolean is not true then raise exception 'title model not identified'; end if;
 if (app.purchase_title_identifies_model('おうちクラウド')->>'identified')::boolean then raise exception 'title without model identified'; end if;
 if (app.purchase_title_identifies_model('純正リモコン')->>'accessory')::boolean is not true then raise exception 'remote not accessory'; end if;
 reset role;
end $test$;
rollback;
