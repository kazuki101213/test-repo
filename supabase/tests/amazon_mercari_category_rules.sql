-- 2026-12-06 Amazonのカテゴリ → メルカリのカテゴリの決まりで、対応表を自動で結ぶ。
begin;
do $$
declare p1 uuid; p2 uuid; p3 uuid; p4 uuid; n integer; ids integer[];
begin
  insert into app.products(asin, product_no, maker, model_no) values ('BRULTEST01', 930101, 'Rmaker', 'R-1') returning id into p1;
  insert into app.products(asin, product_no, maker, model_no) values ('BRULTEST02', 930102, 'Rmaker', 'R-2') returning id into p2;
  insert into app.products(asin, product_no, maker, model_no) values ('BRULTEST03', 930103, 'Rmaker', 'R-3') returning id into p3;
  perform app.save_amazon_category(p1, 'r-bd', 'ブルーレイレコーダー', '家電＆カメラ > カテゴリー別 > テレビ・レコーダー > ブルーレイプレーヤー・レコーダー > ブルーレイレコーダー');
  perform app.save_amazon_category(p2, 'r-bell', 'ベル', 'スポーツ＆アウトドア > カテゴリー別 > 自転車 > 自転車アクセサリ > ベル');
  insert into app.products(asin, product_no, maker, model_no) values ('BRULTEST04', 930104, 'Rmaker', 'R-4') returning id into p4;
  perform app.save_amazon_category(p4, 'r-bdp', 'ブルーレイプレーヤー', '家電＆カメラ > カテゴリー別 > テレビ・レコーダー > ブルーレイプレーヤー・レコーダー > ブルーレイプレーヤー');
  perform app.save_amazon_category(p3, 'r-pet', '首輪', 'ペット用品 > 犬 > 首輪');
  -- 手で入れた対応は変えない
  insert into app.amazon_mercari_category_map(amazon_category_id, mercari_category_ids, note) values ('r-bell', '{3888,1139}', '手で');
  n := app.apply_amazon_mercari_category_rules();
  if n < 1 then raise exception 'nothing applied %', n; end if;
  select mercari_category_ids into ids from app.amazon_mercari_category_map where amazon_category_id='r-bd';
  if ids <> '{878,3888,9879}' then raise exception 'bd mapped %', ids; end if;
  if (select note from app.amazon_mercari_category_map where amazon_category_id='r-bd') not like '自動%' then raise exception 'note'; end if;
  if (select mercari_category_ids from app.amazon_mercari_category_map where amazon_category_id='r-bdp') <> '{878,3888,9879}' then raise exception 'player mapped'; end if;
  if (select mercari_category_ids from app.amazon_mercari_category_map where amazon_category_id='r-bell') <> '{3888,1139}' then raise exception 'manual overwritten'; end if;
  if exists (select 1 from app.amazon_mercari_category_map where amazon_category_id='r-pet') then raise exception 'unmatched mapped'; end if;
  -- もう一度でも増えない
  if app.apply_amazon_mercari_category_rules() <> 0 then raise exception 'not idempotent'; end if;
  -- 決まりを変えると、自動で結んだ対応も追いかける（手の対応は変えない）
  update app.amazon_mercari_category_rules set mercari_category_ids='{3888,7}' where path_like='%テレビ・レコーダー%';
  if app.apply_amazon_mercari_category_rules() < 1 then raise exception 'rule change not applied'; end if;
  if (select mercari_category_ids from app.amazon_mercari_category_map where amazon_category_id='r-bd') <> '{3888,7}' then raise exception 'auto row not updated'; end if;
  if (select mercari_category_ids from app.amazon_mercari_category_map where amazon_category_id='r-bell') <> '{3888,1139}' then raise exception 'manual changed'; end if;
  -- より優先の決まりを足すと、その決まりへ移る
  insert into app.amazon_mercari_category_rules(priority, path_like, mercari_category_ids) values (1, '%ブルーレイレコーダー', '{3888,849}');
  perform app.apply_amazon_mercari_category_rules();
  if (select mercari_category_ids from app.amazon_mercari_category_map where amazon_category_id='r-bd') <> '{3888,849}'
     or (select note from app.amazon_mercari_category_map where amazon_category_id='r-bd') <> '自動（決まり：%ブルーレイレコーダー）' then raise exception 'higher rule not followed'; end if;
  if (select mercari_category_ids from app.amazon_mercari_category_map where amazon_category_id='r-bdp') <> '{3888,7}' then raise exception 'player should follow its rule'; end if;
  if (select note from app.amazon_mercari_category_map where amazon_category_id='r-bell') <> '手で' then raise exception 'manual note changed'; end if;
  -- 「自動」で始まる note でも、手で入れた行（auto=false）は触らない
  insert into app.amazon_mercari_category_map(amazon_category_id, mercari_category_ids, note) values ('r-man', '{3888,69}', '自動っぽい手の行');
  -- 決まりが全部当てはまらなくなったら自動の行は消える（絞らない）。手の行は残る
  delete from app.amazon_mercari_category_rules where path_like in ('%ブルーレイレコーダー', '%テレビ・レコーダー%', '%ブルーレイ%', 'スポーツ＆アウトドア%');
  perform app.apply_amazon_mercari_category_rules();
  if (select note from app.amazon_mercari_category_map where amazon_category_id='r-bd') <> '自動（決まり：家電＆カメラ%）' then raise exception 'bd not moved to next rule'; end if;
  -- 当てはまる決まりが無くなった自動の行は消える（絞らない側）
  insert into app.amazon_mercari_category_rules(priority, path_like, mercari_category_ids) values (500, 'ペット用品%', '{3888,69}');
  perform app.apply_amazon_mercari_category_rules();
  if (select mercari_category_ids from app.amazon_mercari_category_map where amazon_category_id='r-pet') <> '{3888,69}' then raise exception 'pet rule not applied'; end if;
  delete from app.amazon_mercari_category_rules where path_like = 'ペット用品%';
  perform app.apply_amazon_mercari_category_rules();
  if exists (select 1 from app.amazon_mercari_category_map where amazon_category_id='r-pet') then raise exception 'orphan auto row kept'; end if;
  if not exists (select 1 from app.amazon_mercari_category_map where amazon_category_id='r-bell') then raise exception 'manual row removed'; end if;
  if (select mercari_category_ids from app.amazon_mercari_category_map where amazon_category_id='r-man') <> '{3888,69}' then raise exception 'manual auto-like row touched'; end if;
  if (select mercari_category_ids from app.amazon_mercari_category_map where amazon_category_id='r-bdp') <> '{3888,79,841}'
     or (select note from app.amazon_mercari_category_map where amazon_category_id='r-bdp') <> '自動（決まり：家電＆カメラ%）' then raise exception 'player not moved to next rule'; end if;
  -- 商品が無効になったカテゴリの自動の行は消える
  update app.products set is_active = false where id = p4;
  perform app.apply_amazon_mercari_category_rules();
  if exists (select 1 from app.amazon_mercari_category_map where amazon_category_id='r-bdp') then raise exception 'inactive category kept'; end if;
  if app.apply_amazon_mercari_category_rules() <> 0 then raise exception 'not idempotent after changes'; end if;
  -- 点検：決まりに当てはまらない物だけ知らせる
  perform app.check_category_health();
  if not exists (select 1 from app.sale_notices where source_key like '["category-health", "unmapped", "r-pet"%') then raise exception 'unmatched not notified'; end if;
  if exists (select 1 from app.sale_notices where source_key like '["category-health", "unmapped", "r-bd"%') then raise exception 'mapped notified'; end if;
  -- どの決まりも 3888 を含む（間違ったASINでも、AV機器を落とさない）
  begin insert into app.amazon_mercari_category_rules(priority, path_like, mercari_category_ids) values (1, 'x%', '{7}'); raise exception 'rule without 3888 accepted';
  exception when check_violation then null; end;
  if has_function_privilege('authenticated','app.apply_amazon_mercari_category_rules()','EXECUTE') then raise exception 'exposed'; end if;
  if has_table_privilege('authenticated','app.amazon_mercari_category_rules','SELECT') then raise exception 'rules exposed'; end if;
end $$;
rollback;
