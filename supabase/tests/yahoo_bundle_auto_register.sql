-- ヤフオクのまとめて取引の自動登録（2026-12-27）：2点だけ登録、売上は触らない、発送日を写す、
-- 3点以上・不明な商品ID・配送コード発行済みは登録せず知らせる、管理者だけ。
begin;
do $$
begin
  if has_function_privilege('anon','app.extension_register_delivery_bundle(text,text,text[])','execute') then
    raise exception 'bundle register is callable by anon';
  end if;
end $$;
select set_config('request.jwt.claim.sub',(select p.user_id from app.profiles p join app.staff s on s.id=p.staff_id where s.role='admin' and s.is_active limit 1)::text,true);
do $$
declare
  ids uuid[] := '{}';
  lots int[] := array[989801,989802,989803,989804,989805,989806,989807];
  exts text[] := array['k98980100','x98980200','k98980300','x98980400','x98980500','k98980600','x98980700'];
  item_id uuid;
  r text;
  n integer;
  rec app.items;
begin
  for k in 1..7 loop
    insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel)
      select lots[k],p.id,d.id,current_date,'Bundle fixture '||k,1000,'ヤフオク','ヤフオク'
      from app.staff p,app.staff d where p.code='AA' and d.code='DD' returning id into strict item_id;
    update app.items set status='取引中', seller_trade_key=exts[k] where id=item_id;
    insert into app.seller_listings(item_id,channel,account_id,external_id,url)
      values(item_id,'ヤフオク','auctions-2',exts[k],'https://page.auctions.yahoo.co.jp/jp/auction/'||exts[k]);
    update app.seller_listings set observed_status='取引中',trade_key=exts[k],observed_at=now() where external_id=exts[k];
    ids := ids || item_id;
  end loop;
  select count(*) into n from app.items where id = any(ids) and status = '取引中';
  if n <> 7 then raise exception 'fixtures are not 取引中: % (%)', n, (select string_agg(status::text, ',') from app.items where id = any(ids)); end if;

  -- 代表の売上と発送日を先に入れておく（相手には売上を重ねない・発送日は写す）。
  update app.items set sold_price = 39833, payout_amount = 34796, seller_trade_key = exts[1] || ':x' where id = ids[1];
  update app.items set shipped_on = current_date - 1 where id = ids[1];
  select * into rec from app.items where id = ids[1];
  if rec.status not in ('取引中','販売済') then raise exception 'primary status after shipping: %', rec.status; end if;

  r := app.extension_register_delivery_bundle('auctions-2', upper(exts[1]), array[exts[2]]);
  if r <> 'registered' then raise exception 'pair not registered: %', r; end if;
  if not exists(select 1 from app.delivery_line_bundles where primary_item_id = ids[1] and member_item_id = ids[2]) then
    raise exception 'bundle row missing';
  end if;
  select * into rec from app.items where id = ids[2];
  if rec.shipped_on is distinct from current_date - 1 then raise exception 'shipped_on not copied: %', rec.shipped_on; end if;
  if rec.sold_price is not null or rec.payout_amount is not null or rec.sold_on is not null then
    raise exception 'member sale changed';
  end if;
  if (select sold_price from app.items where id = ids[1]) <> 39833 then raise exception 'primary sale changed'; end if;
  if app.extension_register_delivery_bundle('auctions-2', exts[1], array[exts[2]]) <> 'unchanged' then
    raise exception 'repeat was not unchanged';
  end if;

  -- 3点以上は登録しない・知らせる。
  r := app.extension_register_delivery_bundle('auctions-2', exts[3], array[exts[4], exts[5]]);
  if r <> 'refused' then raise exception '3 items: %', r; end if;
  if exists(select 1 from app.delivery_line_bundles where primary_item_id = ids[3]) then raise exception '3 items registered'; end if;
  if not exists(select 1 from app.sale_notices where source_key like '["bundle-register", "auctions-2", "' || exts[3] || '",%' and message like '%3点%') then
    raise exception '3 items notice missing';
  end if;

  -- 商品IDが決まらない・別アカウントは登録しない。
  if app.extension_register_delivery_bundle('auctions-2', exts[3], array['z99999999']) <> 'refused' then raise exception 'unknown member accepted'; end if;
  if app.extension_register_delivery_bundle('auctions-1', exts[3], array[exts[4]]) <> 'refused' then raise exception 'other account accepted'; end if;

  -- 別の組の商品は登録しない（代表 ids[1] の相手は1点まで）。
  if app.extension_register_delivery_bundle('auctions-2', exts[1], array[exts[3]]) <> 'refused' then raise exception 'second member accepted'; end if;
  if app.extension_register_delivery_bundle('auctions-2', exts[3], array[exts[2]]) <> 'refused' then raise exception 'member moved to another bundle'; end if;

  -- 相手の配送コードの発行が始まっていれば登録しない。
  insert into app.seller_operations(id,item_id,actor_id,kind,channel,account_id,expected_status,expected_updated_at,payload,status)
    select gen_random_uuid(), i.id, (select id from app.staff where code='AA'), 'shipping_code', 'ヤフオク', 'auctions-2', i.status, i.updated_at, '{}'::jsonb, 'succeeded'
    from app.items i where i.id = ids[7];
  if app.extension_register_delivery_bundle('auctions-2', exts[6], array[exts[7]]) <> 'refused' then raise exception 'issued code accepted'; end if;
  if exists(select 1 from app.delivery_line_bundles where primary_item_id = ids[6]) then raise exception 'issued code registered'; end if;

  -- 不正な入力は断る。
  begin
    perform app.extension_register_delivery_bundle('auctions-2', exts[3], array[exts[3]]);
    raise exception 'self bundle accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform app.extension_register_delivery_bundle('mercari-2', exts[3], array[exts[4]]);
    raise exception 'mercari accepted';
  exception when invalid_parameter_value then null;
  end;
end $$;
select set_config('request.jwt.claim.sub',(select p.user_id from app.profiles p join app.staff s on s.id=p.staff_id where s.role<>'admin' limit 1)::text,true);
do $$
begin
  begin
    perform app.extension_register_delivery_bundle('auctions-2', 'k98980300', array['x98980400']);
    raise exception 'Non-admin could register bundles';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;
