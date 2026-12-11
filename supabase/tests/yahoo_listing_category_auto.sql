-- 2026-12-11 ヤフオクの出品カテゴリの自動判定。
begin;
do $$
declare admin_user text; v_staff uuid; p uuid; q uuid; it uuid; pending uuid; res jsonb; n integer; picked integer;
begin
  select user_id::text into strict admin_user from app.profiles where staff_id=(select id from app.staff where code='AA') limit 1;
  perform set_config('request.jwt.claim.sub',admin_user,true);
  select id into strict v_staff from app.staff where code='AA';
  insert into app.products(asin, product_no, maker, model_no) values ('BYLCTEST01', 930201, 'X', 'YL-1') returning id into p;
  insert into app.products(asin, product_no, maker, model_no) values ('BYLCTEST02', 930202, 'X', 'YL-2') returning id into q;
  if app.product_yahoo_listing_category(p) is not null then raise exception 'empty should be null'; end if;
  -- 管理者以外は報告も対象の読み取りもできない
  perform set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000000',true);
  begin perform app.watch_report_yahoo_categories('[]'); raise exception 'non admin accepted';
  exception when sqlstate '42501' then null; end;
  begin perform app.watch_yahoo_category_lookups(2); raise exception 'non admin lookups';
  exception when sqlstate '42501' then null; end;
  perform set_config('request.jwt.claim.sub',admin_user,true);
  -- 1票だけでは決めない。道筋からカテゴリの名前と親を覚える
  n := app.watch_report_yahoo_categories(jsonb_build_array(jsonb_build_object('product_id',p,'category_id',990003,'votes',1,
        'path',jsonb_build_array(jsonb_build_object('id',990001,'name','スポーツ'),jsonb_build_object('id',990002,'name','自転車'),jsonb_build_object('id',990003,'name','バッテリー')))));
  if n <> 1 or app.product_yahoo_listing_category(p) is not null then raise exception 'one vote decided %', n; end if;
  if (select parent_id from app.yahoo_categories where id=990003) <> 990002 or (select parent_id from app.yahoo_categories where id=990001) is not null
    then raise exception 'parents wrong'; end if;
  -- 2票以上で過半数なら決まる。形のおかしい行（道筋の最後が違う・番号が変・UUIDが変・名前が長すぎる）は使わない
  perform app.watch_report_yahoo_categories(jsonb_build_array(
    jsonb_build_object('product_id',p,'category_id',990003,'votes',3,'path',jsonb_build_array(jsonb_build_object('id',990001,'name','スポーツ'),jsonb_build_object('id',990002,'name','自転車'),jsonb_build_object('id',990003,'name','バッテリー'))),
    jsonb_build_object('product_id',p,'category_id',990004,'votes',1,'path',jsonb_build_array(jsonb_build_object('id',990001,'name','スポーツ'),jsonb_build_object('id',990004,'name','充電器'))),
    jsonb_build_object('product_id',p,'category_id',990005,'votes',50,'path',jsonb_build_array(jsonb_build_object('id',990006,'name','違う'))),
    jsonb_build_object('product_id',p,'category_id',990007,'votes',50,'path',jsonb_build_array(jsonb_build_object('id','x','name','変'),jsonb_build_object('id',990007,'name','変'))),
    jsonb_build_object('product_id',p,'category_id',990008,'votes',50,'path',jsonb_build_array(jsonb_build_object('id',990008,'name',repeat('長',101)))),
    jsonb_build_object('product_id','not-a-uuid','category_id',990003,'votes',9,'path',jsonb_build_array(jsonb_build_object('id',990003,'name','バッテリー')))));
  if exists (select 1 from app.yahoo_categories where id in (990005,990006,990007,990008)) then raise exception 'bad path stored'; end if;
  res := app.product_yahoo_listing_category(p);
  if res->>'id' <> '990003' or res->>'name' <> 'バッテリー' or res->>'source' <> 'market'
     or res->'trail' <> '[{"id":990001,"name":"スポーツ"},{"id":990002,"name":"自転車"},{"id":990003,"name":"バッテリー"}]'::jsonb
     or res->>'path' <> 'スポーツ > 自転車 > バッテリー' then raise exception 'market decision %', res; end if;
  -- 下の段があるカテゴリ（990002 の下に 990003）の票は数えない
  perform app.watch_report_yahoo_categories(jsonb_build_array(jsonb_build_object('product_id',p,'category_id',990002,'votes',50,'path',jsonb_build_array(jsonb_build_object('id',990001,'name','スポーツ'),jsonb_build_object('id',990002,'name','自転車')))));
  if app.product_yahoo_listing_category(p)->>'id' <> '990003' then raise exception 'non leaf counted %', app.product_yahoo_listing_category(p); end if;
  -- 数は減らさない
  perform app.watch_report_yahoo_categories(jsonb_build_array(jsonb_build_object('product_id',p,'category_id',990003,'votes',1,'path',jsonb_build_array(jsonb_build_object('id',990001,'name','スポーツ'),jsonb_build_object('id',990002,'name','自転車'),jsonb_build_object('id',990003,'name','バッテリー')))));
  if (select votes from app.product_yahoo_category_votes where product_id=p and category_id=990003) <> 3 then raise exception 'votes decreased'; end if;
  -- 半分ちょうどなら決めない
  perform app.watch_report_yahoo_categories(jsonb_build_array(
    jsonb_build_object('product_id',q,'category_id',990003,'votes',2,'path',jsonb_build_array(jsonb_build_object('id',990001,'name','スポーツ'),jsonb_build_object('id',990002,'name','自転車'),jsonb_build_object('id',990003,'name','バッテリー'))),
    jsonb_build_object('product_id',q,'category_id',990004,'votes',2,'path',jsonb_build_array(jsonb_build_object('id',990001,'name','スポーツ'),jsonb_build_object('id',990004,'name','充電器')))));
  if app.product_yahoo_listing_category(q) is not null then raise exception 'tie decided'; end if;
  -- 出品待ちの調べる対象：ヤフオクの出品待ちで、まだ決まらない商品だけ。渡したら24時間は渡さない
  insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,product_id,sales_channel)
    values((select coalesce(max(lot_seq),0)+1 from app.items),v_staff,v_staff,current_date,'YL-2',10,'ヤフオク',q,'ヤフオク') returning id into pending;
  update app.items set status='商品登録前' where id=pending;
  select count(*) into picked from app.watch_yahoo_category_lookups(20) w where w.product_id=q;
  if picked <> 1 then raise exception 'pending not picked'; end if;
  select count(*) into picked from app.watch_yahoo_category_lookups(20) w where w.product_id=q;
  if picked <> 0 then raise exception 'picked twice within 24h'; end if;
  -- 出品画面：見られる人には返す、ヤフオク以外の商品には返さない
  if app.listing_yahoo_category(pending) is not null then raise exception 'undecided returned'; end if;
  -- 前にヤフオクへ出品して成功したカテゴリ（番号）を優先する
  insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,product_id,sales_channel)
    values((select coalesce(max(lot_seq),0)+1 from app.items),v_staff,v_staff,current_date,'YL-2',10,'ヤフオク',q,'ヤフオク') returning id into it;
  insert into app.seller_operations(id,item_id,actor_id,kind,channel,account_id,expected_status,expected_updated_at,payload)
    select gen_random_uuid(),id,purchaser_id,'listing','ヤフオク','auctions-1',status,updated_at,jsonb_build_object('listingCategory','充電器','yahooCategoryId',990004) from app.items where id=it;
  update app.seller_operations set status='succeeded' where item_id=it;
  res := app.listing_yahoo_category(pending);
  if res->>'id' <> '990004' or res->>'source' <> 'listing' or res->>'path' <> 'スポーツ > 充電器' then raise exception 'listing decision %', res; end if;
  -- 覚えていない番号の出品は使わない
  update app.seller_operations set payload = jsonb_build_object('yahooCategoryId',123) where item_id = it;
  if app.product_yahoo_listing_category(q) is not null then raise exception 'unknown id used'; end if;
  -- 見られない人には返さない
  perform set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000000',true);
  update app.seller_operations set payload = jsonb_build_object('yahooCategoryId',990004) where item_id = it;
  if app.listing_yahoo_category(pending) is not null then raise exception 'returned to outsider'; end if;
  perform set_config('request.jwt.claim.sub',admin_user,true);
  update app.items set sales_channel='メルカリ' where id=pending;
  if app.listing_yahoo_category(pending) is not null then raise exception 'non yahoo returned'; end if;
  raise notice 'yahoo listing category tests passed';
end $$;
rollback;
