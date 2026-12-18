-- 2026-12-18：同じ型番の色違い（金額が違う）を、題名の色で決める。決まらないものは写真の判定（Gemini）を候補の中から入れる。
begin;
do $test$
declare aa uuid; today date := (now() at time zone 'Asia/Tokyo')::date; r record; row_of jsonb; result jsonb;
  p_black uuid; p_blue uuid; p_pink uuid; d_none uuid; d_photo uuid; d_conflict uuid; c jsonb; ok boolean;
begin
 select id into aa from app.staff where code='AA';
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=aa limit 1),true);
 insert into app.products(asin, model_no, maker, color, variant_label, list_price, payout_estimate) values
  ('BZZCOL0001','ZZCOL-313','SONY 黒 本体',null,'本体&USB',6980,5479),
  ('BZZCOL0002','ZZCOL-313','SONY 青 本体',null,'本体&USB',7980,6395),
  ('BZZCOL0003','ZZCOL-313','SONY ピ 本体',null,'本体&USB',7437,5897),
  ('BZZCOL0004','ZZTXT-9','SHARP',null,null,10000,8000),
  ('BZZCOL0005','ZZTXT-9','SHARP',null,null,12000,9000);
 select id into p_black from app.products where asin='BZZCOL0001';
 select id into p_blue from app.products where asin='BZZCOL0002';
 select id into p_pink from app.products where asin='BZZCOL0003';

 -- 色の読み取り
 if app.text_color_keys('SONY ウォークマン ZZCOL-313 ブルー 動作確認済み') <> array['blue'] then raise exception 'blue not read'; end if;
 if app.text_color_keys('ブルーレイレコーダー 本体') <> '{}'::text[] then raise exception 'Blu-ray must not be blue'; end if;
 if app.text_color_keys('黒ずみあり 面白い 料金込み') <> '{}'::text[] then raise exception 'kanji inside words must not be colors'; end if;
 if app.text_color_keys('ウォークマン（黒）') <> array['black'] then raise exception 'bracketed kanji color not read'; end if;
 if app.text_color_keys('黄色 本体') <> array['yellow'] then raise exception 'yellow not read'; end if;
 if app.text_color_keys('SONY ピ 本体', true) <> array['pink'] then raise exception 'label abbreviation not read'; end if;
 if app.text_color_keys('SONY ピ 本体') <> '{}'::text[] then raise exception 'abbreviation must be read only in labels'; end if;
 if app.text_color_keys('文字黒', true) <> '{}'::text[] then raise exception 'letter color must not be read'; end if;
 -- Codex指摘（12/18）：カタカナ語の一部・「青色LED」は色にしない
 if app.text_color_keys('ブルーライトカット ブラックフライデー グレード ホワイトボード 青色LED') <> '{}'::text[] then raise exception 'words containing color names must not be colors: %', app.text_color_keys('ブルーライトカット ブラックフライデー グレード ホワイトボード 青色LED'); end if;
 if app.text_color_keys('ライトブルー') <> '{}'::text[] then raise exception 'prefixed katakana color must not be read in titles'; end if;
 if app.text_color_keys('Panasonic ミストグレー', true) <> array['gray'] then raise exception 'label mist gray not read'; end if;
 if app.text_color_keys('ブルー系 美品') <> array['blue'] then raise exception 'blue with kanji suffix not read'; end if;

 set local role authenticated;
 row_of := jsonb_build_object('purchased_at',today,'cost_amount',1000);
 result := app.extension_sync_purchase_drafts('メルカリ','fixture',jsonb_build_array(
  row_of||jsonb_build_object('marketplace_item_id','zzc-blue','marketplace_url','https://jp.mercari.com/item/zzc-blue','title','SONY ウォークマン ZZCOL-313 ブルー 動作確認済み'),
  row_of||jsonb_build_object('marketplace_item_id','zzc-kuro','marketplace_url','https://jp.mercari.com/item/zzc-kuro','title','ウォークマン ZZCOL-313（黒）'),
  row_of||jsonb_build_object('marketplace_item_id','zzc-none','marketplace_url','https://jp.mercari.com/item/zzc-none','title','ウォークマン ZZCOL-313 本体'),
  row_of||jsonb_build_object('marketplace_item_id','zzc-two','marketplace_url','https://jp.mercari.com/item/zzc-two','title','ZZCOL-313 ブラック ブルー 2台'),
  row_of||jsonb_build_object('marketplace_item_id','zzc-other','marketplace_url','https://jp.mercari.com/item/zzc-other','title','ZZCOL-313 ホワイト'),
  row_of||jsonb_build_object('marketplace_item_id','zzc-txt','marketplace_url','https://jp.mercari.com/item/zzc-txt','title','ZZTXT-9 ブラック')),false);
 if (result->>'inserted')::int<>6 then raise exception 'fixture drafts were not inserted: %',result; end if;
 reset role;

 select * into r from app.marketplace_purchase_drafts where marketplace_item_id='zzc-blue';
 if r.product_id is distinct from p_blue or r.planned_price is distinct from 7980 or r.planned_payout is distinct from 6395 or r.asin is distinct from 'BZZCOL0002' or r.model_no is distinct from 'ZZCOL-313'
 then raise exception 'title color blue must pick the blue row: %',row_to_json(r); end if;
 select * into r from app.marketplace_purchase_drafts where marketplace_item_id='zzc-kuro';
 if r.product_id is distinct from p_black then raise exception 'title color black must pick the black row: %',row_to_json(r); end if;
 for r in select * from app.marketplace_purchase_drafts where marketplace_item_id in ('zzc-none','zzc-two','zzc-other','zzc-txt') loop
  if r.product_id is not null or r.model_no is not null then raise exception 'ambiguous color must stay unidentified: %',row_to_json(r); end if;
 end loop;
 select id into d_none from app.marketplace_purchase_drafts where marketplace_item_id='zzc-none';
 select id into d_conflict from app.marketplace_purchase_drafts where marketplace_item_id='zzc-other';
 select id into d_photo from app.marketplace_purchase_drafts where marketplace_item_id='zzc-two';

 -- 写真で判定する対象（管理者だけ）。色が書いていない行は対象、決まった行は対象外。候補のない型番（ラベルの無い2行）は候補が2行あれば対象。
 set local role authenticated;
 c := app.purchase_draft_variant_targets('メルカリ','fixture');
 reset role;
 if not exists (select 1 from jsonb_array_elements(c) x where (x->>'id')::uuid=d_none) then raise exception 'uncolored draft must be a photo target: %',c; end if;
 if exists (select 1 from jsonb_array_elements(c) x where x->>'marketplace_item_id' in ('zzc-blue','zzc-kuro')) then raise exception 'decided drafts must not be targets: %',c; end if;

 c := app.purchase_draft_variant_candidates(d_none);
 if jsonb_array_length(c)<>3 or not exists (select 1 from jsonb_array_elements(c) x where (x->>'id')::uuid=p_pink and x->>'label' like '%ピ%') then raise exception 'candidates wrong: %',c; end if;

 -- 写真の判定を入れる：色の書いていない題名はそのまま入る
 perform app.purchase_draft_variant_attempt(d_none);
 select * into r from app.marketplace_purchase_drafts where id=d_none;
 if r.variant_reason is distinct from '写真の判定に失敗（1回目）' then raise exception 'attempt reason not written: %',row_to_json(r); end if;
 ok := app.purchase_draft_variant_apply(d_none, p_pink, '写真2枚目がピンク');
 select * into r from app.marketplace_purchase_drafts where id=d_none;
 if not ok or r.product_id is distinct from p_pink or r.planned_price is distinct from 7437 or r.variant_reason is distinct from '写真2枚目がピンク' or r.variant_attempts<>1 or r.variant_checked_at is null
 then raise exception 'photo verdict not applied: %',row_to_json(r); end if;
 if app.purchase_draft_variant_apply(d_none, p_black, 'x') then raise exception 'decided draft must not be overwritten'; end if;

 -- 題名の色（ホワイト）と食い違う答えは入れない（未特定のまま、もう判定しない）
 ok := app.purchase_draft_variant_apply(d_conflict, p_black, '写真で黒');
 select * into r from app.marketplace_purchase_drafts where id=d_conflict;
 if not ok or r.product_id is not null or r.variant_checked_at is null or r.variant_reason not like '%食い違う%' then raise exception 'conflicting verdict must not be applied: %',row_to_json(r); end if;

 -- 「ブラック ブルー」と2色書いてある題名に1色を入れるのも食い違い
 ok := app.purchase_draft_variant_apply(d_photo, p_blue, '写真で青');
 select * into r from app.marketplace_purchase_drafts where id=d_photo;
 if r.product_id is not null then raise exception 'two-color title must not take one color: %',row_to_json(r); end if;

 -- 候補にない商品は入れない
 begin
  perform app.purchase_draft_variant_apply((select id from app.marketplace_purchase_drafts where marketplace_item_id='zzc-txt'), p_blue, 'x');
  raise exception 'non-candidate accepted';
 exception when others then
  if sqlerrm not like '%候補にない%' then raise; end if;
 end;

 -- 選べなかったときは理由だけ残し、対象から外れる
 ok := app.purchase_draft_variant_apply((select id from app.marketplace_purchase_drafts where marketplace_item_id='zzc-txt'), null, null);
 select * into r from app.marketplace_purchase_drafts where marketplace_item_id='zzc-txt';
 if not ok or r.product_id is not null or r.variant_reason is distinct from '写真でも判定できず' then raise exception 'undecided verdict not recorded: %',row_to_json(r); end if;
 set local role authenticated;
 c := app.purchase_draft_variant_targets('メルカリ','fixture');
 reset role;
 if exists (select 1 from jsonb_array_elements(c) x where x->>'marketplace_item_id'='zzc-txt') then raise exception 'checked draft must leave targets: %',c; end if;

 -- 管理者以外は対象を読めない、サービスロール用の関数はログインした人が呼べない
 if has_function_privilege('authenticated','app.purchase_draft_variant_apply(uuid,uuid,text)','execute') then raise exception 'apply must be service only'; end if;
 if has_function_privilege('authenticated','app.purchase_draft_variant_candidates(uuid)','execute') then raise exception 'candidates must be service only'; end if;
end $test$;
rollback;
