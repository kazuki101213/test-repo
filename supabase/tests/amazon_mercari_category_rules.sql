-- 2026-12-06 Amazonのカテゴリ → メルカリのカテゴリの決まりで、対応表を自動で結ぶ。
begin;
do $$
declare p1 uuid; p2 uuid; p3 uuid; n integer; ids integer[];
begin
  insert into app.products(asin, product_no, maker, model_no) values ('BRULTEST01', 930101, 'Rmaker', 'R-1') returning id into p1;
  insert into app.products(asin, product_no, maker, model_no) values ('BRULTEST02', 930102, 'Rmaker', 'R-2') returning id into p2;
  insert into app.products(asin, product_no, maker, model_no) values ('BRULTEST03', 930103, 'Rmaker', 'R-3') returning id into p3;
  perform app.save_amazon_category(p1, 'r-bd', 'ブルーレイレコーダー', '家電＆カメラ > カテゴリー別 > テレビ・レコーダー > ブルーレイプレーヤー・レコーダー > ブルーレイレコーダー');
  perform app.save_amazon_category(p2, 'r-bell', 'ベル', 'スポーツ＆アウトドア > カテゴリー別 > 自転車 > 自転車アクセサリ > ベル');
  perform app.save_amazon_category(p3, 'r-pet', '首輪', 'ペット用品 > 犬 > 首輪');
  -- 手で入れた対応は変えない
  insert into app.amazon_mercari_category_map(amazon_category_id, mercari_category_ids, note) values ('r-bell', '{3888,1139}', '手で');
  n := app.apply_amazon_mercari_category_rules();
  if n < 1 then raise exception 'nothing applied %', n; end if;
  select mercari_category_ids into ids from app.amazon_mercari_category_map where amazon_category_id='r-bd';
  if ids <> '{878,3888,9879}' then raise exception 'bd mapped %', ids; end if;
  if (select note from app.amazon_mercari_category_map where amazon_category_id='r-bd') not like '自動%' then raise exception 'note'; end if;
  if (select mercari_category_ids from app.amazon_mercari_category_map where amazon_category_id='r-bell') <> '{3888,1139}' then raise exception 'manual overwritten'; end if;
  if exists (select 1 from app.amazon_mercari_category_map where amazon_category_id='r-pet') then raise exception 'unmatched mapped'; end if;
  -- もう一度でも増えない
  if app.apply_amazon_mercari_category_rules() <> 0 then raise exception 'not idempotent'; end if;
  -- 決まりを変えると、自動で結んだ対応も追いかける（手の対応は変えない）
  update app.amazon_mercari_category_rules set mercari_category_ids='{3888,7}' where path_like='%テレビ・レコーダー%';
  if app.apply_amazon_mercari_category_rules() < 1 then raise exception 'rule change not applied'; end if;
  if (select mercari_category_ids from app.amazon_mercari_category_map where amazon_category_id='r-bd') <> '{3888,7}' then raise exception 'auto row not updated'; end if;
  if (select mercari_category_ids from app.amazon_mercari_category_map where amazon_category_id='r-bell') <> '{3888,1139}' then raise exception 'manual changed'; end if;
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
