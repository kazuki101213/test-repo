-- 同じASINは持ち主（長部）の商品だけを巡回し、もう1人の商品はそれに合わせる（2026-12-27）
begin;
insert into app.staff(code, name, role, is_active) values ('QX', 'Second patrol admin', 'admin', true);
do $test$
declare
  aa uuid := (select id from app.staff where code='AA');
  qx uuid := (select id from app.staff where code='QX');
  dd uuid := (select id from app.staff where code='DD');
  p_aa uuid; p_qx uuid; p_own uuid; i_qx uuid; r app.products; n integer;
begin
  if app.owner_staff_id() <> aa then raise exception '持ち主がAAでない'; end if;
  insert into app.products(asin, model_no, owner_staff_id, list_price, payout_estimate, target_cost, turnover) values ('B0FOLLOW01', 'FOLLOWX-W550', aa, 16980, 14379, 10983, '低') returning id into p_aa;
  insert into app.products(asin, model_no, owner_staff_id, list_price, payout_estimate, target_cost, turnover) values ('B0FOLLOW01', 'FOLLOWX-W550', qx, 16850, 14260, 10890, '低') returning id into p_qx;
  insert into app.products(asin, model_no, owner_staff_id, list_price, payout_estimate) values ('B0FOLLOW02', 'FOLLOWX-OWN', qx, 5000, 4000) returning id into p_own;
  insert into app.items(sku, lot_seq, title, purchaser_id, deliverer_id, purchased_at, cost_amount, marketplace, sales_channel, status, asin, product_id)
    values ('998901-QXDD-20890101-10', 998901, 'q', qx, dd, '2089-01-01', 1000, 'ヤフオク', 'FBA2', '受取前', 'B0FOLLOW01', p_qx) returning id into i_qx;

  -- 巡回に出るのは持ち主の商品と、もう1人の商品リストにしか無い商品だけ
  if (select count(*) from app.price_patrol_due_all(60) where id = p_qx) <> 0 then raise exception 'もう1人の同じ商品が巡回に出た'; end if;
  if (select count(*) from app.price_patrol_due_all(60) where id in (p_aa, p_own)) <> 2 then raise exception '巡回に出るはずの商品が出ない'; end if;

  -- 持ち主の価格が変わったら、もう1人も同じ価格・在庫の販売予定も同じ・履歴と確認の記録も残る
  if not app.price_patrol_apply(p_aa, 'keepa', 16980, 17500, 14379, 14856, 10983, 11356, '{}'::jsonb) then raise exception '持ち主の価格が変わらない'; end if;
  perform app.price_patrol_record(p_aa, 'keepa', 17500, '値上げ', '{"rule":"x"}'::jsonb, null);
  select * into r from app.products where id = p_qx;
  if (r.list_price, r.payout_estimate, r.target_cost) is distinct from (17500::bigint, 14856::bigint, 11356::bigint) then raise exception 'もう1人が合わない: % % %', r.list_price, r.payout_estimate, r.target_cost; end if;
  if (select (planned_price, planned_payout) = (17500::bigint, 14856::bigint) from app.items where id = i_qx) is not true then raise exception '在庫の販売予定がそろわない'; end if;
  if (select count(*) from app.price_patrol_changes where product_id = p_qx and old_price = 16850 and new_price = 17500 and detail->>'followed' = p_aa::text) <> 1 then raise exception '履歴が残らない'; end if;
  if (select (outcome, market_price) = ('値上げ', 17500::bigint) and detail->>'rule' = 'x' and detail->>'followed' = p_aa::text from app.price_patrol_checks where product_id = p_qx) is not true then raise exception '確認の記録が残らない'; end if;
  if exists (select 1 from app.price_patrol_due_all(60) where id in (p_aa, p_qx)) then raise exception '確かめたばかりの商品が巡回に出た'; end if;

  -- 利益率がちがえば仕入れ目標は自分の利益率で計算する
  update app.products set list_price = 17000, payout_estimate = 14400, target_profit_rate = 10, target_cost = 12700 where id = p_qx;
  perform app.price_patrol_record(p_aa, 'keepa', 30000, '10%超の差（反映しない）', '{}'::jsonb, null);
  select * into r from app.products where id = p_qx;
  if (r.list_price, r.payout_estimate, r.target_cost) is distinct from (17500::bigint, 14856::bigint, 13106::bigint) then raise exception '10%%超で持ち主が止まっても、持ち主の今の価格に合わせる: % % %', r.list_price, r.payout_estimate, r.target_cost; end if;
  -- 手で入れた仕入れ目標は残す
  update app.products set list_price = 17000, payout_estimate = 14400, target_cost = 9999 where id = p_qx;
  perform app.price_patrol_record(p_aa, 'keepa', null, '相場なし', '{}'::jsonb, null);
  select * into r from app.products where id = p_qx;
  if (r.list_price, r.target_cost) is distinct from (17500::bigint, 9999::bigint) then raise exception '手で入れた仕入れ目標が消えた: % %', r.list_price, r.target_cost; end if;
  -- もうそろっていれば履歴を増やさない
  select count(*) into n from app.price_patrol_changes where product_id = p_qx;
  perform app.price_patrol_record(p_aa, 'keepa', 17500, '同じ価格', '{}'::jsonb, null);
  if (select count(*) from app.price_patrol_changes where product_id = p_qx) <> n then raise exception '同じ価格なのに履歴が増えた'; end if;

  -- もう1人の商品を記録しても、持ち主の商品は変わらない
  update app.products set list_price = 20000, payout_estimate = 17000 where id = p_qx;
  if app.price_patrol_follow(p_qx) <> 0 or (select list_price from app.products where id = p_aa) <> 17500 then raise exception '逆向きに合わせた'; end if;

  -- 合わせられないときも、確認の記録は残す（同じ商品を何度も巡回しない）
  update app.products set payout_estimate = 14856, list_price = 17600 where id = p_qx;
  perform app.price_patrol_record(p_aa, 'keepa', 17500, '同じ価格', '{}'::jsonb, null);
  if (select error is not null and checked_at = now() from app.price_patrol_checks where product_id = p_qx) is not true then raise exception '失敗の記録が残らない'; end if;

  -- 後から登録した同じASINは、持ち主の商品をすぐ巡回して合わせる
  delete from app.price_patrol_checks where product_id = p_qx;
  if (select count(*) from app.price_patrol_due_all(60) where id = p_aa) <> 1 then raise exception '後から登録した分がすぐ巡回されない'; end if;
  -- 持ち主の商品を使わなくしたら、もう1人の商品を自分で巡回する
  update app.products set is_active = false where id = p_aa;
  if (select count(*) from app.price_patrol_due_all(60) where id = p_qx) <> 1 then raise exception '持ち主の商品が無いのに巡回に出ない'; end if;

  if has_function_privilege('authenticated', 'app.price_patrol_follow(uuid)', 'execute')
     or has_function_privilege('authenticated', 'app.price_patrol_record(uuid,text,bigint,text,jsonb,text)', 'execute')
     or has_function_privilege('authenticated', 'app.price_patrol_due_all(integer)', 'execute') then raise exception '権限が広い'; end if;
end
$test$;
rollback;
