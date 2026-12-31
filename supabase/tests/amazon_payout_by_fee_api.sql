-- 2026-12-31：Amazonの利益は比率ではなく、売れた値段・変えた値段の手数料APIの金額で出す。
begin;
do $$
declare
  t timestamptz; lease uuid; a uuid; b uuid; f uuid; upd uuid; row_json jsonb; c record; msg text; est bigint; n integer;
begin
  if has_function_privilege('authenticated','app.finish_amazon_payout_check(uuid,bigint,text)','execute')
    or has_function_privilege('anon','app.claim_amazon_payout_check()','execute')
    or has_function_privilege('authenticated','app.record_amazon_sale_notice(text,uuid,text,bigint,bigint)','execute')
    or has_table_privilege('authenticated','app.amazon_payout_checks','select') then
    raise exception '画面から手数料の取り直しを操作できてしまう';
  end if;
  select enabled_at into strict t from app.amazon_sale_poll where account_id='amazon-2';
  lease:=(app.claim_amazon_sale_poll('amazon-2')->>'lease')::uuid;
  for n in 1..2 loop
    insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,asin,planned_price,planned_payout)
      select 989700+n,p.id,d.id,(t at time zone 'Asia/Tokyo')::date,'Fee fixture',19800,'ヤフオク','FBA2','B00000002'||n,27800,29733
      from app.staff p,app.staff d where p.code='AA' and d.code='DD' returning id into strict f;
    update app.items set status='出品中',product_registered_at=t-interval '1 minute' where id=f;
    if n=1 then a:=f; else b:=f; end if;
  end loop;

  -- 出品中にAmazonの価格を変えた：最後に変えた値段で1回だけ取り直す。
  insert into app.amazon_price_updates(item_id,price,verified,source,created_by) values(a,27000,true,'extension','11111111-1111-1111-1111-111111111111');
  insert into app.amazon_price_updates(item_id,price,verified,source,created_by) values(a,26800,true,'extension','11111111-1111-1111-1111-111111111111');
  select * into c from app.claim_amazon_payout_check();
  if c.price is distinct from 26800 or c.asin<>'B000000021' or not c.fba or c.account_id<>'amazon-2' then raise exception '価格変更の確認が違う: %',c; end if;
  if (select count(*) from app.amazon_payout_checks where item_id=a and result='skipped')<>1 then raise exception '前の価格変更が残っている'; end if;
  if exists(select 1 from app.claim_amazon_payout_check()) then raise exception '同じ確認を2回渡した'; end if;
  -- 取れなかった時は金額を変えず、待ちに残る。
  perform app.finish_amazon_payout_check(c.id,null,'x');
  if (select planned_payout from app.items where id=a)<>29733
    or (select done_at from app.amazon_payout_checks where id=c.id) is not null then raise exception '失敗した確認で金額が変わった'; end if;
  if not app.finish_amazon_payout_check(c.id,23381) then raise exception '価格変更後の金額を入れられない'; end if;
  if (select (planned_price,planned_payout) from app.items where id=a) is distinct from (26800::bigint,23381::bigint)
    or (select (old_price,old_payout,new_payout) from app.amazon_payout_checks where id=c.id) is distinct from (27800::bigint,29733::bigint,23381::bigint) then
    raise exception '価格変更後の金額か記録が違う';
  end if;

  -- 売れた時：手数料APIの金額で通知の利益・取引中の振込想定金額・日別売上を出す（比率 29733/27800 は使わない）。
  row_json:=jsonb_build_array(jsonb_build_object('order_id','123-1234567-0000001','line_id','fee-1','sku',(select sku from app.items where id=b),
    'asin','B000000022','product_title','x','fulfillment','AMAZON','purchased_at',t,'amount',26800,'payout',23381));
  if (select count(*) from app.amazon_sale_lines_to_price('amazon-2',row_json))<>1 then raise exception '新しい注文の手数料を取らない'; end if;
  if app.record_amazon_sale_page('amazon-2',lease,row_json)<>1 or app.record_amazon_sale_page('amazon-2',lease,row_json)<>0 then raise exception '通知の数が違う'; end if;
  if exists(select 1 from app.amazon_sale_lines_to_price('amazon-2',row_json)) then raise exception '通知済みの注文の手数料をまた取る'; end if;
  select message,payout_estimate into msg,est from app.sale_notices where item_id=b;
  if msg not like '%｜26,800円｜3,581円／13.4\%' or est<>23381 then raise exception '通知の利益が違う: % %',msg,est; end if;
  if (select (status::text,planned_price,planned_payout) from app.items where id=b) is distinct from ('取引中'::text,26800::bigint,23381::bigint) then
    raise exception '取引中の振込想定金額が違う';
  end if;
  if (select app.sale_notice_payout(i,26800,'["amazon-2", "x", "y"]',est) from app.items i where i.id=b)<>23381 then raise exception '日別売上の見込みが違う'; end if;

  -- 手数料が取れなかった時：通知は止めず概算と付け、待ちに残って後で直る。
  row_json:=jsonb_build_array(jsonb_build_object('order_id','123-1234567-0000002','line_id','fee-2','sku',(select sku from app.items where id=a),
    'asin','B000000021','product_title','x','fulfillment','AMAZON','purchased_at',t,'amount',25800));
  if app.record_amazon_sale_page('amazon-2',lease,row_json)<>1 then raise exception '手数料が無いと通知が止まる'; end if;
  select message,payout_estimate into msg,est from app.sale_notices where item_id=a;
  if msg not like '%｜約2,581円／10.0\%（概算）' or est is not null then raise exception '概算の通知が違う: % %',msg,est; end if;
  if (select planned_price from app.items where id=a)<>26800 then raise exception '取れる前に金額が変わった'; end if;
  select * into c from app.claim_amazon_payout_check();
  if c.price is distinct from 25800 or not app.finish_amazon_payout_check(c.id,22480) then raise exception '売れた後の取り直しができない'; end if;
  if (select payout_estimate from app.sale_notices where item_id=a)<>22480 or (select planned_payout from app.items where id=a)<>22480 then
    raise exception '取り直した金額が入っていない';
  end if;

  -- 出品前の商品は、振込想定金額だけ直し、販売想定価格（Amazonの出品価格につながる）は変えない。
  insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,asin,planned_price,planned_payout)
    select 989710,p.id,d.id,current_date,'Fee fixture',1000,'ヤフオク','FBA2','B000000023',20000,17000
    from app.staff p,app.staff d where p.code='AA' and d.code='DD' returning id into strict f;
  insert into app.amazon_payout_checks(item_id,reason,price) values(f,'recheck',19000) returning id into upd;
  perform app.finish_amazon_payout_check(upd,16000);
  if (select (planned_price,planned_payout) from app.items where id=f) is distinct from (20000::bigint,17000::bigint) then raise exception '出品前の販売想定価格が変わった'; end if;
  insert into app.amazon_payout_checks(item_id,reason,price) values(f,'recheck',20000) returning id into upd;
  perform app.finish_amazon_payout_check(upd,17164);
  if (select (planned_price,planned_payout) from app.items where id=f) is distinct from (20000::bigint,17164::bigint) then raise exception '出品前の見直しができない'; end if;

  -- 自己発送だけ、送料500円をさらに引く。FBAに切り替えたら取り直し、500円は残らない。
  insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,asin,planned_price,planned_payout)
    select 989711,p.id,d.id,(t at time zone 'Asia/Tokyo')::date,'Self fixture',12800,'ヤフオク','自己発送2','B000000024',17140,14525
    from app.staff p,app.staff d where p.code='AA' and d.code='DD' returning id into strict f;
  update app.items set status='出品中',product_registered_at=t-interval '1 minute' where id=f;
  select * into c from app.claim_amazon_payout_check();
  if c.price is distinct from 17140 or c.fba then raise exception '自己発送の出品で取り直さない: %',c; end if;
  perform app.finish_amazon_payout_check(c.id,15200);
  if (select planned_payout from app.items where id=f)<>14700 then raise exception '自己発送の送料が引かれていない'; end if;
  if exists(select 1 from app.claim_amazon_payout_check()) then raise exception '自分の書き込みで待ちが増えた'; end if;
  update app.items set sales_channel='FBA2' where id=f;
  select * into c from app.claim_amazon_payout_check();
  if c.fba is distinct from true then raise exception 'FBAへの切り替えで取り直さない'; end if;
  perform app.finish_amazon_payout_check(c.id,14525);
  if (select planned_payout from app.items where id=f)<>14525 then raise exception 'FBAに切り替えた後も送料が残る'; end if;
  update app.items set sales_channel='自己発送2' where id=f;
  row_json:=jsonb_build_array(jsonb_build_object('order_id','123-1234567-0000003','line_id','fee-3','sku',(select sku from app.items where id=f),
    'asin','B000000024','product_title','x','fulfillment','MERCHANT','purchased_at',t,'amount',17140,'payout',15200));
  if app.record_amazon_sale_page('amazon-2',lease,row_json)<>1 then raise exception '自己発送の注文が通知されない'; end if;
  select message,payout_estimate into msg,est from app.sale_notices where item_id=f;
  if msg not like '%｜17,140円｜1,900円／11.1\%' or est<>14700 or (select planned_payout from app.items where id=f)<>14700
    or (select shipping_cost from app.items where id=f)<>0 then raise exception '自己発送の売れた時の利益が違う: % %',msg,est; end if;

  -- メルカリ・ヤフオクの見込みは今までと同じ。
  if exists(select 1 from app.items i where i.sales_channel in ('メルカリ','ヤフオク')
      and app.sale_notice_payout(i,10000,'["mercari-1", "m1", "m1"]',null) is distinct from app.dashboard_notice_payout(i,10000)) then
    raise exception 'フリマの見込みが変わった';
  end if;
end $$;
rollback;
