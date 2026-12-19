-- 2026-12-18：仕入れリストの作業ラインを、商品リストのサイズ区分（ブ・モ・小）と題名で決める。
begin;
do $test$
declare aa uuid; today date := (now() at time zone 'Asia/Tokyo')::date; r record; row_of jsonb; result jsonb; p_small uuid;
begin
 select id into aa from app.staff where code='AA';
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=aa limit 1),true);
 insert into app.products(asin, model_no, maker, list_price, payout_estimate, shipping_category) values
  ('BZZWS00001','ZZWS-BD1','SHARP',20000,16000,'ブ'),
  ('BZZWS00002','ZZWS-MON1','LG',20000,16000,'モ'),
  ('BZZWS00003','ZZWS-WALK1','SONY',6000,4800,'小');
 -- 小の商品は Amazon の区分（梱包の大きさ）で決める。ウォークマンは 12×8×1.5cm・120g → 小型
 update app.products set package_length_mm=120, package_width_mm=80, package_height_mm=15, package_weight_g=120 where asin='BZZWS00003';
 select id into p_small from app.products where asin='BZZWS00003';

 if app.work_stream_for_shipping_category('ブ')<>'ブルーレイ' or app.work_stream_for_shipping_category('モ')<>'テレビ'
  or app.work_stream_for_shipping_category(null) is not null
 then raise exception 'shipping category mapping is wrong'; end if;

 set local role authenticated;
 row_of := jsonb_build_object('purchased_at',today,'cost_amount',1000);
 result := app.extension_sync_purchase_drafts('メルカリ','fixture',jsonb_build_array(
  row_of||jsonb_build_object('marketplace_item_id','zzws-bd','marketplace_url','https://jp.mercari.com/item/zzws-bd','title','SHARP ZZWS-BD1 本体'),
  row_of||jsonb_build_object('marketplace_item_id','zzws-mon','marketplace_url','https://jp.mercari.com/item/zzws-mon','title','LG ZZWS-MON1 モニター'),
  row_of||jsonb_build_object('marketplace_item_id','zzws-walk','marketplace_url','https://jp.mercari.com/item/zzws-walk','title','SONY ウォークマン ZZWS-WALK1'),
  row_of||jsonb_build_object('marketplace_item_id','zzws-rec','marketplace_url','https://jp.mercari.com/item/zzws-rec','title','パナソニック ブルーレイレコーダー DMR-ZZ999'),
  row_of||jsonb_build_object('marketplace_item_id','zzws-remote','marketplace_url','https://jp.mercari.com/item/zzws-remote','title','ブルーレイレコーダー用リモコン N2QAYB000000'),
  row_of||jsonb_build_object('marketplace_item_id','zzws-unknown','marketplace_url','https://jp.mercari.com/item/zzws-unknown','title','よく分からない道具 ZZQQ-1')),false);
 if (result->>'inserted')::int<>6 then raise exception 'fixture drafts were not inserted: %',result; end if;
 reset role;

 for r in select marketplace_item_id id, work_stream::text ws, product_id from app.marketplace_purchase_drafts where marketplace_item_id like 'zzws-%' loop
  if (r.id='zzws-bd' and r.ws is distinct from 'ブルーレイ') or (r.id='zzws-mon' and r.ws is distinct from 'テレビ')
   or (r.id='zzws-walk' and r.ws is distinct from '小型') or (r.id='zzws-rec' and r.ws is distinct from 'ブルーレイ')
   or (r.id='zzws-remote' and r.ws is not null) or (r.id='zzws-unknown' and r.ws is not null)
  then raise exception 'wrong work stream: % %', r.id, r.ws; end if;
 end loop;

 -- 商品リストのサイズ区分を直すと、仕入れリストの行も直る。
 update app.products set shipping_category='ブ' where id=p_small;
 select work_stream::text ws into r from app.marketplace_purchase_drafts where marketplace_item_id='zzws-walk';
 if r.ws is distinct from 'ブルーレイ' then raise exception 'draft did not follow the shipping category change: %', r.ws; end if;

 -- 商品が外れたら（未特定に戻ったら）、題名だけで決め直す。
 update app.marketplace_purchase_drafts set product_id=null where marketplace_item_id='zzws-walk';
 select work_stream::text ws into r from app.marketplace_purchase_drafts where marketplace_item_id='zzws-walk';
 if r.ws is not null then raise exception 'unidentified walkman must be undetermined: %', r.ws; end if;
end;
$test$;
rollback;

-- 2026-12-18：商品ごとの作業ラインの指定は、サイズ区分より優先する。
begin;
do $test$
declare aa uuid; today date := (now() at time zone 'Asia/Tokyo')::date; r record; p uuid;
begin
 select id into aa from app.staff where code='AA';
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=aa limit 1),true);
 insert into app.products(asin, model_no, maker, list_price, payout_estimate, shipping_category) values ('BZZWS00009','ZZWS-PLAY9','LG',20000,16000,'モ') returning id into p;
 set local role authenticated;
 perform app.extension_sync_purchase_drafts('メルカリ','fixture',jsonb_build_array(jsonb_build_object('purchased_at',today,'cost_amount',1000,
  'marketplace_item_id','zzws-play','marketplace_url','https://jp.mercari.com/item/zzws-play','title','LG ZZWS-PLAY9 プレーヤー')),false);
 reset role;
 select work_stream::text ws into r from app.marketplace_purchase_drafts where marketplace_item_id='zzws-play';
 if r.ws is distinct from 'テレビ' then raise exception 'without override it follows shipping: %', r.ws; end if;
 update app.products set work_stream='ブルーレイ' where id=p;
 select work_stream::text ws into r from app.marketplace_purchase_drafts where marketplace_item_id='zzws-play';
 if r.ws is distinct from 'ブルーレイ' then raise exception 'override must win: %', r.ws; end if;
 update app.products set shipping_category='小' where id=p;
 select work_stream::text ws into r from app.marketplace_purchase_drafts where marketplace_item_id='zzws-play';
 if r.ws is distinct from 'ブルーレイ' then raise exception 'override must survive shipping change: %', r.ws; end if;
 if (select work_stream::text from app.products where asin='B07C1VLDGQ') is distinct from 'ブルーレイ' and exists(select 1 from app.products where asin='B07C1VLDGQ') then raise exception 'UBK90 override missing'; end if;
end;
$test$;
rollback;

-- 大きさが後から読めたら、仕入れリストの行も区分に決まる（Codex指摘）。
begin;
do $test$
declare aa uuid; today date := (now() at time zone 'Asia/Tokyo')::date; r record; p uuid; iid uuid;
begin
 select id into aa from app.staff where code='AA';
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=aa limit 1),true);
 insert into app.products(asin, model_no, maker, list_price, payout_estimate, shipping_category) values ('BZZWS00010','ZZWS-RADIO1','SONY',6000,4800,'小') returning id into p;
 set local role authenticated;
 perform app.extension_sync_purchase_drafts('メルカリ','fixture',jsonb_build_array(jsonb_build_object('purchased_at',today,'cost_amount',1000,
  'marketplace_item_id','zzws-radio','marketplace_url','https://jp.mercari.com/item/zzws-radio','title','SONY ラジオ ZZWS-RADIO1')),false);
 reset role;
 select work_stream::text ws into r from app.marketplace_purchase_drafts where marketplace_item_id='zzws-radio';
 if r.ws is not null then raise exception 'unknown size must be undetermined: %', r.ws; end if;
 perform app.save_amazon_package(p, 300, 200, 100, 800);
 select work_stream::text ws into r from app.marketplace_purchase_drafts where marketplace_item_id='zzws-radio';
 if r.ws is distinct from '標準' then raise exception 'draft must follow package size: %', r.ws; end if;
 -- 在庫の「その他（旧小物）」も区分に直る
 insert into app.items(sku, lot_seq, purchased_at, title, cost_amount, product_id, work_stream, purchaser_id, deliverer_id, marketplace, sales_channel)
  values ('999901-AAAA-20261218-1000', 999901, today, 'ZZWS-RADIO1', 1000, p, 'その他', aa, aa, 'メルカリ', 'FBA') returning id into iid;
 perform app.save_amazon_package(p, 300, 200, 100, 800);
 if (select work_stream::text from app.items where id=iid) is distinct from '標準' then raise exception 'legacy item must follow size tier'; end if;
 -- 配送の画面へ渡す箱の大きさ（2026-12-19）
 if app.item_package_size(iid)->>'tier' is distinct from '標準' or app.item_package_size(iid)->'sidesMm' is distinct from '[300,200,100]'::jsonb then raise exception 'package size for shipping: %', app.item_package_size(iid); end if;
 if app.seller_operation_context(iid)->'package_size'->>'tier' is distinct from '標準' then raise exception 'context package size'; end if;
 -- モニター・ブルーレイは大きさで分けない
 update app.products set shipping_category='ブ' where id=p;
 if app.item_package_size(iid) is not null then raise exception 'recorder must not use package size'; end if;
 update app.products set shipping_category='小' where id=p;
 -- ASIN を変えたら前の大きさを残さない
 update app.products set asin='BZZWS00019' where id=p;
 if (select amazon_size_tier is not null or package_length_mm is not null or amazon_package_checked_at is not null from app.products where id=p) then raise exception 'asin change must reset package'; end if;
end;
$test$;
rollback;

-- 2026-12-18：Amazon のサイズ区分（小型・標準・大型・特大型）の境目
do $test$
begin
 if app.amazon_size_tier_of(250,180,20,250) is distinct from '小型' then raise exception 'small edge'; end if;
 if app.amazon_size_tier_of(20,250,180,250) is distinct from '小型' then raise exception 'small edge any order'; end if;
 if app.amazon_size_tier_of(250,180,21,250) is distinct from '標準' then raise exception 'standard by height'; end if;
 if app.amazon_size_tier_of(250,180,20,251) is distinct from '標準' then raise exception 'standard by weight'; end if;
 if app.amazon_size_tier_of(450,350,200,9000) is distinct from '標準' then raise exception 'standard edge'; end if;
 if app.amazon_size_tier_of(500,50,30,500) is distinct from '大型' then raise exception 'large by longest side'; end if;
 if app.amazon_size_tier_of(450,350,200,9001) is distinct from '大型' then raise exception 'large by weight'; end if;
 if app.amazon_size_tier_of(1000,600,399,39999) is distinct from '大型' then raise exception 'large edge'; end if;
 if app.amazon_size_tier_of(1000,600,400,1000) is distinct from '特大型' then raise exception 'xl by total'; end if;
 if app.amazon_size_tier_of(500,400,300,40000) is distinct from '特大型' then raise exception 'xl by weight'; end if;
 if app.amazon_size_tier_of(null,1,1,1) is not null then raise exception 'missing must be null'; end if;
 if app.product_work_stream(null,'小',null) is not null then raise exception 'unknown tier must be undetermined'; end if;
 if app.product_work_stream(null,'小','標準') is distinct from '標準' then raise exception 'tier work stream'; end if;
 if app.product_work_stream('ブルーレイ','小','標準') is distinct from 'ブルーレイ' then raise exception 'override wins'; end if;
end;
$test$;
