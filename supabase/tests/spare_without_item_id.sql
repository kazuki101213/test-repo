-- 商品IDのない「Amazon返品」の予備でも登録でき、本体の商品IDがリモコンに写らないこと。
begin;
do $test$
declare buyer uuid; holder uuid; spare uuid; result jsonb; body app.items; acc app.items; n integer; item_id text;
begin
 select id into buyer from app.staff where code='AA';
 select id into holder from app.staff where code='II';
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=buyer limit 1),true);
 foreach item_id in array array[null,'m10000000001'] loop
  n:=case when item_id is null then 899971 else 899972 end;
  -- 本体と一緒に登録
  insert into app.spare_accessories(owner_staff_id,purchaser_id,title,cost_amount,marketplace,marketplace_item_id,usage_note)
  values(holder,buyer,'リモコン',0,'Amazon返品',item_id,'2151a') returning id into spare;
  result:=app.register_item_with_spare(jsonb_build_object('lot_seq',n,'purchaser_id',buyer,'deliverer_id',holder,
   'purchased_at','2026-12-20','title','BDZ-ZW1700','cost_amount',17500,'marketplace','ヤフフリ','marketplace_item_id','z9'||n,
   'marketplace_url','https://paypayfleamarket.yahoo.co.jp/item/z9'||n,'sales_channel','FBA2','work_stream','ブルーレイ'),spare);
  select * into strict body from app.items where id=(result->>'id')::uuid;
  select * into strict acc from app.items where parent_item_id=body.id and is_accessory;
  if acc.marketplace_item_id is distinct from item_id or acc.marketplace_url is not null or acc.marketplace::text<>'Amazon返品'
     or body.marketplace_item_id is distinct from 'z9'||n then raise exception '本体と一緒の登録が違う %',to_jsonb(acc);end if;
  if not exists(select 1 from app.spare_accessories where id=spare and used_for_item_id=body.id) then raise exception '予備が使用済みでない';end if;
  -- 登録済みの本体に付属品だけ足す
  insert into app.spare_accessories(owner_staff_id,purchaser_id,title,cost_amount,marketplace,marketplace_item_id)
  values(buyer,buyer,'リモコン',0,'Amazon返品',item_id) returning id into spare;
  result:=app.register_item_with_spare(jsonb_build_object('lot_seq',n,'is_accessory',true,'purchaser_id',buyer,'deliverer_id',holder,
   'purchased_at','2026-12-20','title','リモコン','cost_amount',0,'marketplace','メルカリ','sales_channel','FBA2','work_stream','付属品'),spare);
  select * into strict acc from app.items where id=(result->>'id')::uuid;
  if acc.marketplace_item_id is distinct from item_id or acc.marketplace_url is not null or acc.parent_item_id<>body.id
  then raise exception '付属品だけの登録が違う %',to_jsonb(acc);end if;
  if not exists(select 1 from app.spare_shipping_tasks where spare_id=spare and recipient_staff_id=holder) then raise exception '発送依頼がない';end if;
 end loop;
 -- 予備を使わない登録は従来どおり本体の商品IDを写す
 insert into app.items(lot_seq,is_accessory,purchaser_id,deliverer_id,title,cost_amount,marketplace,purchased_at,sales_channel,work_stream)
 values(899971,true,buyer,holder,'リモコン',0,'Amazon返品','2026-12-20','FBA2','付属品') returning * into acc;
 if acc.marketplace_item_id is distinct from 'z9899971' then raise exception '予備を使わない登録が変わった %',acc.marketplace_item_id;end if;
 raise notice 'spare_without_item_id OK';
end $test$;
rollback;
