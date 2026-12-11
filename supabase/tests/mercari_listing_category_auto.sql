-- 2026-12-11 メルカリの出品カテゴリの自動判定。
begin;
do $$
declare admin_user text; v_staff uuid; p uuid; q uuid; it uuid; pending uuid; res jsonb; rows jsonb; n integer;
begin
  select user_id::text into strict admin_user from app.profiles where staff_id=(select id from app.staff where code='AA') limit 1;
  perform set_config('request.jwt.claim.sub',admin_user,true);
  select id into strict v_staff from app.staff where code='AA';
  -- テスト用のカテゴリ：100 > 101 > 102(充電器), 100 > 103 > 104(充電器), 100 > 105（下の段あり）
  delete from app.mercari_categories where id between 900100 and 900199;
  insert into app.mercari_categories(id,name,parent_id,path) values
    (900100,'車',0,'車'),(900101,'自転車',900100,'車 > 自転車'),(900102,'充電器',900101,'車 > 自転車 > 充電器'),
    (900103,'スマホ',900100,'車 > スマホ'),(900104,'充電器',900103,'車 > スマホ > 充電器'),(900105,'ユニーク葉',900103,'車 > スマホ > ユニーク葉');
  insert into app.products(asin, product_no, maker, model_no) values ('BMLCTEST01', 930101, 'X', 'ML-1') returning id into p;
  insert into app.products(asin, product_no, maker, model_no) values ('BMLCTEST02', 930102, 'X', 'ML-2') returning id into q;
  -- 何も無ければ null
  if app.product_mercari_listing_category(p) is not null then raise exception 'empty should be null'; end if;
  -- 管理者以外は報告できない
  perform set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000000',true);
  begin perform app.watch_report_mercari_categories('[]'); raise exception 'non admin accepted';
  exception when sqlstate '42501' then null; end;
  perform set_config('request.jwt.claim.sub',admin_user,true);
  -- 1票だけでは決めない
  n := app.watch_report_mercari_categories(jsonb_build_array(jsonb_build_object('product_id',p,'category_id',900102,'votes',1)));
  if n <> 1 or app.product_mercari_listing_category(p) is not null then raise exception 'one vote decided %', n; end if;
  -- 2票で過半数なら決まる（道筋つき）
  perform app.watch_report_mercari_categories(jsonb_build_array(
    jsonb_build_object('product_id',p,'category_id',900102,'votes',3),
    jsonb_build_object('product_id',p,'category_id',900104,'votes',1),
    jsonb_build_object('product_id',p,'category_id',999999999,'votes',9),
    jsonb_build_object('product_id','not-a-uuid','category_id',900102,'votes',9)));
  res := app.product_mercari_listing_category(p);
  if res->>'id' <> '900102' or res->>'name' <> '充電器' or res->>'source' <> 'market'
     or res->'trail' <> '[{"id":900100,"name":"車"},{"id":900101,"name":"自転車"},{"id":900102,"name":"充電器"}]'::jsonb
     or res->>'path' <> '車 > 自転車 > 充電器' then raise exception 'market decision %', res; end if;
  -- 数は減らさない（古い報告で上書きしない）
  perform app.watch_report_mercari_categories(jsonb_build_array(jsonb_build_object('product_id',p,'category_id',900102,'votes',1)));
  if (select votes from app.product_mercari_category_votes where product_id=p and category_id=900102) <> 3 then raise exception 'votes decreased'; end if;
  -- 半分ちょうどなら決めない
  perform app.watch_report_mercari_categories(jsonb_build_array(jsonb_build_object('product_id',q,'category_id',900102,'votes',2),jsonb_build_object('product_id',q,'category_id',900104,'votes',2)));
  if app.product_mercari_listing_category(q) is not null then raise exception 'tie decided'; end if;
  -- 下の段があるカテゴリの票は数えない
  perform app.watch_report_mercari_categories(jsonb_build_array(jsonb_build_object('product_id',q,'category_id',900103,'votes',50)));
  if app.product_mercari_listing_category(q) is not null then raise exception 'non leaf decided'; end if;
  -- 前にメルカリへ出品したカテゴリ（番号つき）を優先する
  insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,product_id,sales_channel)
    values((select coalesce(max(lot_seq),0)+1 from app.items),v_staff,v_staff,current_date,'ML-2',10,'メルカリ',q,'メルカリ') returning id into it;
  insert into app.seller_operations(id,item_id,actor_id,kind,channel,account_id,expected_status,expected_updated_at,payload)
    select gen_random_uuid(),id,purchaser_id,'listing','メルカリ','mercari-1',status,updated_at,jsonb_build_object('listingCategory','充電器','mercariCategoryId',900104) from app.items where id=it;
  update app.seller_operations set status='succeeded' where item_id=it;
  res := app.product_mercari_listing_category(q);
  if res->>'id' <> '900104' or res->>'source' <> 'listing' then raise exception 'listing decision %', res; end if;
  -- 名前だけの昔の出品は、その名前が1つだけのときに使う（「充電器」は2つあるので使わない）
  update app.seller_operations set payload = jsonb_build_object('listingCategory','充電器') where item_id = it;
  if app.product_mercari_listing_category(q) is not null then raise exception 'ambiguous name used'; end if;
  update app.seller_operations set payload = jsonb_build_object('listingCategory','ユニーク葉') where item_id = it;
  if app.product_mercari_listing_category(q)->>'id' <> '900105' then raise exception 'unique name not used %', app.product_mercari_listing_category(q); end if;
  -- 出品待ちの調べる対象：出品待ちのメルカリ商品で、まだ決まらないものだけ
  insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,product_id,sales_channel)
    values((select coalesce(max(lot_seq),0)+1 from app.items),v_staff,v_staff,current_date,'ML-2b',10,'メルカリ',q,'メルカリ') returning id into pending;
  update app.items set status='商品登録前' where id=pending;
  if (select status from app.items where id=pending)::text <> '商品登録前' then raise exception 'fixture status %', (select status from app.items where id=pending); end if;
  update app.seller_operations set payload = jsonb_build_object('listingCategory','充電器') where item_id = it;
  if not exists (select 1 from app.watch_mercari_category_lookups(20) l where l.product_id = q) then raise exception 'lookup missing'; end if;
  -- 一度渡したら24時間は渡さない（ほかの商品へ進む）
  if exists (select 1 from app.watch_mercari_category_lookups(20) l where l.product_id = q) then raise exception 'lookup repeated'; end if;
  update app.product_mercari_category_lookups set looked_at = now() - interval '25 hours' where product_id = q;
  if not exists (select 1 from app.watch_mercari_category_lookups(20) l where l.product_id = q) then raise exception 'lookup not retried'; end if;
  update app.product_mercari_category_lookups set looked_at = now() - interval '25 hours' where product_id = q;
  update app.seller_operations set payload = jsonb_build_object('listingCategory','ユニーク葉') where item_id = it;
  if exists (select 1 from app.watch_mercari_category_lookups(20) l where l.product_id = q) then raise exception 'decided product listed'; end if;
  -- 管理者以外は調べる対象を受け取れない
  perform set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000000',true);
  begin perform * from app.watch_mercari_category_lookups(5); raise exception 'non admin lookups accepted';
  exception when sqlstate '42501' then null; end;
  -- 見られない人には出品画面用のカテゴリを返さない
  if app.listing_mercari_category(pending) is not null then raise exception 'unauthorized read'; end if;
  perform set_config('request.jwt.claim.sub',admin_user,true);
  -- 形のおかしい商品番号は、その行だけ外す（報告全体は失敗しない）
  n := app.watch_report_mercari_categories(jsonb_build_array(
    jsonb_build_object('product_id','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa-','category_id',900102,'votes',5),
    jsonb_build_object('product_id',q,'category_id',900102,'votes',7)));
  if n <> 1 then raise exception 'bad uuid row handling %', n; end if;
  -- 出品画面用（管理者は見られる）
  if app.listing_mercari_category(pending)->>'id' <> '900105' then raise exception 'listing screen'; end if;
  raise exception 'rollback-ok';
exception when others then
  if sqlerrm <> 'rollback-ok' then raise; end if;
end $$;
rollback;
