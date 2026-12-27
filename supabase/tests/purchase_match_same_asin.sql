-- 同じASINが2人の商品リストにあるとき、仕入れリストは仕入担当者の商品に決まり、写真の判定に回らない（2026-12-27）
begin;
insert into app.staff(code, name, role, is_active) values ('QY', 'Second match admin', 'admin', true);
do $test$
declare
  aa uuid := (select id from app.staff where code='AA');
  qy uuid := (select id from app.staff where code='QY');
  p_aa uuid; p_qy uuid; p_only uuid; d uuid; d2 uuid; old_d uuid; r record; m record; c jsonb; today date := (now() at time zone 'Asia/Tokyo')::date;
begin
  insert into app.products(asin, model_no, owner_staff_id, list_price, payout_estimate) values ('B0MATCHX01', 'QYPAIR-C10', qy, 21000, 18000) returning id into p_qy;
  insert into app.products(asin, model_no, owner_staff_id, list_price, payout_estimate) values ('B0MATCHX01', 'QYPAIR-C10', aa, 20000, 17000) returning id into p_aa;
  insert into app.products(asin, model_no, owner_staff_id, list_price, payout_estimate) values ('B0MATCHX02', 'QYONLY-C20', qy, 9000, 7000) returning id into p_only;
  -- 本当の種類違い（ASINがちがう）。片方は2人のリストにある
  insert into app.products(asin, model_no, owner_staff_id, maker, list_price, payout_estimate) values
    ('B0MATCHX03', 'QYCOL-W3', aa, 'SONY 黒', 5000, 4000), ('B0MATCHX04', 'QYCOL-W3', aa, 'SONY 青', 6000, 5000), ('B0MATCHX04', 'QYCOL-W3', qy, 'SONY 青', 6000, 5000);

  -- 直す前に「写真でも判定できず」になった行（型番だけ入り、商品は空）
  insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,cost_amount,model_no,planned_price,variant_checked_at,variant_reason)
    values ('ヤフオク','qyold1','https://auctions.yahoo.co.jp/jp/auction/qyold1','fixture','SHARP QYPAIR-C10 レコーダー',1000,'QYPAIR-C10',20000,now(),'写真でも判定できず（候補が同一商品名のため特定できません）') returning id into old_d;
  perform app.rematch_unidentified_purchase_drafts();
  -- 探し直すと、前からの行も仕入担当者（長部）の商品に決まり、「判定できず」が消える
  select * into r from app.marketplace_purchase_drafts where id = old_d;
  if r.product_id is distinct from p_aa or r.asin is distinct from 'B0MATCHX01' or r.variant_reason is not null then raise exception '前からの行が決まらない: %', row_to_json(r); end if;

  -- 価格がちがっていても1つの商品として決まる
  select * into m from app.purchase_text_product_match('SHARP QYPAIR-C10 ブルーレイレコーダー');
  if m.product_id is distinct from p_aa then raise exception '同じASINの2件が決まらない: %', m; end if;
  if exists (select 1 from app.purchase_text_variant_candidates('SHARP QYPAIR-C10 ブルーレイレコーダー')) then raise exception '同じASINの2件が写真の判定の候補に出た'; end if;

  -- 仕入担当者に合わせる
  insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,cost_amount,product_id,product_no,asin,planned_price,planned_payout)
    values ('ヤフオク','qynew1','https://auctions.yahoo.co.jp/jp/auction/qynew1','fixture','SHARP QYPAIR-C10',1000,m.product_id,m.product_no,m.asin,m.planned_price,m.planned_payout) returning id into d;
  select * into r from app.marketplace_purchase_drafts where id = d;
  if r.product_id is distinct from p_aa or r.purchaser_id is distinct from aa then raise exception '長部の仕入れは長部の商品: %', row_to_json(r); end if;
  update app.marketplace_purchase_drafts set purchaser_id = qy where id = d;
  select * into r from app.marketplace_purchase_drafts where id = d;
  if r.product_id is distinct from p_qy or r.planned_price is distinct from 21000 or r.product_no is distinct from (select product_no from app.products where id = p_qy) then raise exception '仕入担当者を変えたら、その人の商品: %', row_to_json(r); end if;
  update app.marketplace_purchase_drafts set planned_price = 25000 where id = d;
  update app.marketplace_purchase_drafts set purchaser_id = aa where id = d;
  select * into r from app.marketplace_purchase_drafts where id = d;
  if r.product_id is distinct from p_aa or r.planned_price is distinct from 25000 then raise exception '手で入れた販売予定が消えた: %', row_to_json(r); end if;
  -- 手で商品を決めたときも「判定できず」は消える。同じ更新で入れた新しい理由は残る
  update app.marketplace_purchase_drafts set product_id = null, variant_reason = '写真でも判定できず' where id = d;
  if (select variant_reason from app.marketplace_purchase_drafts where id = d) is distinct from '写真でも判定できず' then raise exception '決まっていないのに理由が消えた'; end if;
  update app.marketplace_purchase_drafts set product_id = p_aa where id = d;
  if (select variant_reason from app.marketplace_purchase_drafts where id = d) is not null then raise exception '商品が決まったのに理由が残った'; end if;
  update app.marketplace_purchase_drafts set product_id = null, variant_reason = '写真でも判定できず' where id = d;
  update app.marketplace_purchase_drafts set product_id = p_aa, variant_reason = '写真で判定' where id = d;
  if (select variant_reason from app.marketplace_purchase_drafts where id = d) is distinct from '写真で判定' then raise exception '新しい理由が消えた'; end if;
  -- その人のリストに無い商品は、もう1人の分のまま
  insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,cost_amount,product_id,asin,purchaser_id)
    values ('ヤフオク','qynew2','https://auctions.yahoo.co.jp/jp/auction/qynew2','fixture','QYONLY-C20',1000,p_only,'B0MATCHX02',aa) returning id into d2;
  if (select product_id from app.marketplace_purchase_drafts where id = d2) is distinct from p_only then raise exception 'もう1人の分が消えた'; end if;

  -- 種類違い（ASINがちがう）は決めずに写真の判定へ。候補はASINごとに1件
  select * into m from app.purchase_text_product_match('ウォークマン QYCOL-W3 本体');
  if m.product_id is not null then raise exception '種類違いを勝手に決めた: %', m; end if;
  if (select count(*) from app.purchase_text_variant_candidates('ウォークマン QYCOL-W3 本体')) <> 2 then raise exception '種類違いの候補が2件でない'; end if;
  if app.purchase_variant_by_title_color('ウォークマン QYCOL-W3 ブルー') is distinct from (select id from app.products where asin = 'B0MATCHX04' and owner_staff_id = aa) then raise exception '題名の色で決まらない'; end if;

  if has_function_privilege('anon', 'app.purchase_text_product_match(text)', 'execute') then raise exception '権限が広い'; end if;
end
$test$;
rollback;
