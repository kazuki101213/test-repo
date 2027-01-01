-- リモコン・電源コードだけの出品に、題名にある対応機種の本体の型番・金額を入れない。「リモコン付き」の本体はこれまでどおり（2027-01-01）
begin;
do $test$
declare aa uuid := (select id from app.staff where code='AA'); today date := (now() at time zone 'Asia/Tokyo')::date;
  r record; x text; d uuid; row_of jsonb;
begin
  perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=aa limit 1),true);
  -- 単体の出品
  foreach x in array array[
    'AB-4■SONY (BDZ-ZZ3000 -ZZ2000 対応) BDレコーダー用純正リモコン RMT-VR110J 動作保証',
    'SHARP★動作確認済★BDレコーダー BDZ-ZZ3000 用★リモコン★GA962PA',
    '【シャープ 純正 リモコン 54H08】保証 早発送 GB265PA ブルーレイ BDZ-ZZ3000 BD-ZZ2200',
    '【シャープ 純正 リモコン】ブルーレイ BDZ-ZZ3000 等 電池フタ欠品',
    'BDZ-ZZ3000用 リモコン', 'BDZ-ZZ3000用 電源コード', 'BDZ-ZZ3000対応 リモコン', 'BDZ-ZZ3000 リモコンのみ',
    'BDZ-ZZ3000 ＢＤリモコン ＲＭＴ―ＶＲ１１０Ｊ', 'RMT-VR110J BDZ-ZZ3000 電池付き', 'BDZ-ZZ3000用 純正 テレビリモコン 送料無料'] loop
    if not app.purchase_title_is_accessory_only(x) then raise exception '単体の出品を見落とした: %', x; end if;
  end loop;
  -- 本体の出品（迷う書き方も本体のまま）
  foreach x in array array[
    'BDZ-ZZ3000 動作品 リモコンなし', 'BDZ-ZZ3000 ブルーレイレコーダー リモコン付', 'BDZ-ZZ3000 純正リモコン RMT-VR110J付き',
    'BDZ-ZZ3000 ブルーレイレコーダー 純正リモコン(RMT-VR110J)付 動作品', 'BDZ-ZZ3000 本体 リモコン RMT-VR110J', 'BDZ-ZZ3000 + 純正リモコン RMT-VR110J',
    'BDZ-ZZ3000 1TB RMT-VR110J', 'BDZ-ZZ3000 2018年製 リモコン N2QAYB001086', 'BDZ-ZZ3000 専用リモコン付き', 'BDZ-ZZ3000 リモコンのみ欠品',
    'BDZ-ZZ3000 付属品はリモコンのみ', 'BDZ-ZZ3000 リモコン 電源コード', 'BDZ-ZZ3000 4K対応 リモコン', 'BDZ-ZZ3000 電源コードのみ', 'BDZ-ZZ3000 未使用リモコン',
    'BDZ-ZZ3000 リモコンは付属しません', 'BDZ-ZZ3000', '', null] loop
    if app.purchase_title_is_accessory_only(x) is distinct from false then raise exception '本体の出品を単体とみなした: %', x; end if;
  end loop;

  insert into app.products(asin, model_no, list_price, payout_estimate) values ('BZZRMT0001','BDZ-ZZ3000',43000,38000);
  -- 色違い（写真の判定に回る型番）
  insert into app.products(asin, model_no, maker, list_price, payout_estimate) values ('BZZRMT0002','ZZCOL-W300','SONY 黒',5000,4000),('BZZRMT0003','ZZCOL-W300','SONY 青',6000,5000);
  row_of := jsonb_build_object('purchased_at',today,'cost_amount',1000);
  -- 拡張機能の取り込みは何度来ても入らない
  for i in 1..2 loop
    perform app.extension_sync_purchase_drafts('ヤフオク','fixture',jsonb_build_array(
      row_of||jsonb_build_object('marketplace_item_id','zzr1','marketplace_url','https://auctions.yahoo.co.jp/jp/auction/zzr1','title','(BDZ-ZZ3000 -ZZ2000 対応) BDレコーダー用純正リモコン RMT-VR110J','description','型番：BDZ-ZZ3000'),
      row_of||jsonb_build_object('marketplace_item_id','zzr2','marketplace_url','https://auctions.yahoo.co.jp/jp/auction/zzr2','title','SONY BDZ-ZZ3000 ブルーレイレコーダー リモコン付き'),
      row_of||jsonb_build_object('marketplace_item_id','zzr3','marketplace_url','https://auctions.yahoo.co.jp/jp/auction/zzr3','title','ZZCOL-W300用 リモコン')),false);
  end loop;
  perform app.rematch_unidentified_purchase_drafts();
  select * into r from app.marketplace_purchase_drafts where marketplace_item_id='zzr1';
  if r.product_id is not null or r.model_no is not null or r.product_no is not null or r.asin is not null or r.planned_price is not null or r.planned_payout is not null or r.work_stream is not null
  then raise exception 'リモコンに本体が入った: %', row_to_json(r); end if;
  select * into r from app.marketplace_purchase_drafts where marketplace_item_id='zzr2';
  if r.model_no is distinct from 'BDZ-ZZ3000' or r.product_id is null or r.planned_price is distinct from 43000 then raise exception '本体が決まらない: %', row_to_json(r); end if;

  -- 写真からの判定の対象にもならず、結果が来ても入らない
  select id into d from app.marketplace_purchase_drafts where marketplace_item_id='zzr3';
  if (select count(*) from app.purchase_text_variant_candidates('ZZCOL-W300用 リモコン')) <> 2 then raise exception '色違いの用意が違う'; end if;
  if app.purchase_draft_variant_targets('ヤフオク','fixture')::text ~ 'zzr[13]' then raise exception 'リモコンが写真の判定の対象になった'; end if;
  if app.purchase_draft_variant_apply(d,(select id from app.products where asin='BZZRMT0002'),'写真') then raise exception '写真の色の判定でリモコンに本体が入った'; end if;
  if app.purchase_draft_model_apply(d,'BDZ-ZZ3000','写真') then raise exception '写真の型番でリモコンに本体が入った'; end if;
  select * into r from app.marketplace_purchase_drafts where id=d;
  if r.product_id is not null or r.model_no is not null then raise exception '写真の判定でリモコンに本体が入った: %', row_to_json(r); end if;

  if has_function_privilege('anon','app.purchase_title_is_accessory_only(text)','execute') then raise exception '権限が広い'; end if;
end
$test$;
rollback;
