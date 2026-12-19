-- 2026-12-06 メルカリのカテゴリとAmazonのカテゴリの紐付け・取り直し（Amazonは週1回）。
begin;
do $$
declare admin_user text; p uuid; ids integer[]; res jsonb; rows jsonb; n integer;
begin
  select user_id::text into strict admin_user from app.profiles where staff_id=(select id from app.staff where code='AA') limit 1;
  perform set_config('request.jwt.claim.sub',admin_user,true);
  -- 1000件未満の入れ替えは断る（取り込みの失敗で全部消さない）
  begin perform app.replace_mercari_categories('[{"id":1,"name":"x","parent_id":0}]'); raise exception 'small replace accepted';
  exception when sqlstate '22023' then null; end;
  select jsonb_agg(jsonb_build_object('id', g, 'name', 'cat'||g, 'parent_id', case when g=3888 then 0 when g between 3889 and 3999 then 3888 else 0 end))
    into rows from generate_series(3000, 4100) g;
  res := app.replace_mercari_categories(rows);
  if (res->>'total')::int <> 1101 then raise exception 'replace total %', res; end if;
  if (select path from app.mercari_categories where id=3906) <> 'cat3888 > cat3906' then raise exception 'path %', (select path from app.mercari_categories where id=3906); end if;
  insert into app.products(asin, product_no, maker, model_no) values ('BMCTEST001', 930001, 'Mcmaker', 'MC-1') returning id into p;
  perform app.save_amazon_category(p, '2134', 'ブルーレイレコーダー', '家電＆カメラ > ブルーレイレコーダー');
  -- 対応表が無ければ空（絞らない）
  select app.mercari_category_ids(x) into ids from app.products x where x.id=p;
  if ids <> '{}' then raise exception 'unmapped should be empty: %', ids; end if;
  insert into app.amazon_mercari_category_map(amazon_category_id, mercari_category_ids) values ('2134', '{3906,3888,999999}');
  select app.mercari_category_ids(x) into ids from app.products x where x.id=p;
  if ids <> '{3888,3906}' then raise exception 'mapped ids (unknown removed) %', ids; end if;
  -- メルカリから 3906 が消えたら、対応表の残りだけになり、知らせが出る
  select jsonb_agg(e) into rows from jsonb_array_elements(rows) e where (e->>'id')::int <> 3906;
  res := app.replace_mercari_categories(rows);
  if not (res->'missing_in_map') @> '[3906]' then raise exception 'missing not reported %', res; end if;
  select app.mercari_category_ids(x) into ids from app.products x where x.id=p;
  if ids <> '{3888}' then raise exception 'after removal %', ids; end if;
  -- 2026-12-18：箱の大きさをまだ読んでいない商品は、カテゴリが新しくても先に読む
  if not exists (select 1 from app.amazon_category_refresh_targets(100) t where t.id=p) then raise exception 'package-unchecked product not targeted'; end if;
  update app.products set amazon_package_checked_at = now(), amazon_battery_checked_at = now() where id=p;
  -- 取り直し対象：今取り直した商品は1週間たつまで出ない
  if exists (select 1 from app.amazon_category_refresh_targets(100) t where t.id=p) then raise exception 'fresh product targeted'; end if;
  update app.products set amazon_category_checked_at = now() - interval '7 days' where id=p;
  if not exists (select 1 from app.amazon_category_refresh_targets(100) t where t.id=p) then raise exception 'stale product not targeted'; end if;
  -- 権限
  if has_function_privilege('authenticated','app.save_amazon_category(uuid,text,text,text)','EXECUTE')
     or has_function_privilege('authenticated','app.amazon_category_refresh_targets(integer)','EXECUTE') then raise exception 'service-only functions exposed'; end if;
  -- 点検：対応表に無いカテゴリを1回知らせる
  update app.products set amazon_category_id='777', amazon_category_path='ペット用品 > 何か' where id=p;
  n := app.check_category_health();
  if not exists (select 1 from app.sale_notices where source_key like '["category-health", "unmapped", "777"%') then raise exception 'unmapped not notified'; end if;
end $$;
rollback;
