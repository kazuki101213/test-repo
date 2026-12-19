-- 2026-12-19 登録前の画面で Amazon の区分を出す（調べもの）。
begin;
do $$
declare r jsonb; l uuid; first_id uuid;
begin
  perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=(select id from app.staff where code='AA') limit 1),true);
  r := app.amazon_size_lookup('BZZLOOK001');
  if (r->>'done')::boolean then raise exception 'first call must wait %', r; end if;
  select id into strict l from app.amazon_size_lookups where asin='BZZLOOK001';
  -- 2回目の呼び出しは、読んでいる途中なら頼み直さない
  r := app.amazon_size_lookup('BZZLOOK001');
  if (r->>'done')::boolean or (select count(*) from app.amazon_size_lookups where asin='BZZLOOK001') <> 1 then raise exception 'second call %', r; end if;
  select t.id into first_id from app.amazon_category_refresh_targets(1) t;
  if first_id is distinct from l then raise exception 'lookup must be read first'; end if;
  if not app.save_amazon_package(l, 300, 200, 100, 800) then raise exception 'lookup result not saved'; end if;
  perform app.save_amazon_category(l, '1', 'x', 'x');
  r := app.amazon_size_lookup('BZZLOOK001');
  if r is distinct from '{"done":true,"packageSize":{"lengthMm":300,"widthMm":200,"heightMm":100,"weightG":800}}'::jsonb then raise exception 'result %', r; end if;
  if exists (select 1 from app.amazon_category_refresh_targets(100) t where t.id=l) then raise exception 'finished lookup still targeted'; end if;
  if exists (select 1 from app.products where asin='BZZLOOK001') then raise exception 'lookup must not create product'; end if;
  -- 大きさが載っていない商品は、分からないまま終わる
  perform app.amazon_size_lookup('BZZLOOK002');
  perform app.save_amazon_package((select id from app.amazon_size_lookups where asin='BZZLOOK002'), null, null, null, null);
  r := app.amazon_size_lookup('BZZLOOK002');
  if not (r->>'done')::boolean or r->'packageSize' <> 'null'::jsonb then raise exception 'unknown size %', r; end if;
  if app.save_amazon_package(gen_random_uuid(), 1, 1, 1, 1) then raise exception 'unknown id accepted'; end if;
  begin perform app.amazon_size_lookup('bad'); raise exception 'bad asin accepted'; exception when sqlstate '22023' then null; end;
  -- 権限
  perform set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
  begin perform app.amazon_size_lookup('BZZLOOK001'); raise exception 'stranger accepted'; exception when insufficient_privilege then null; end;
  if has_function_privilege('anon','app.amazon_size_lookup(text)','EXECUTE') or has_table_privilege('authenticated','app.amazon_size_lookups','SELECT')
     or has_function_privilege('authenticated','app.amazon_category_refresh_targets(integer)','EXECUTE') then raise exception 'exposed'; end if;
end $$;
rollback;
