-- 価格合わせがAmazonの価格を今の予定販売価格に直したときだけ、いちばん新しい出品受付に followed_price を記録し、
-- 受付の元の価格は変えないこと。出品完了の照合が followed_price を使うこと（2026-12-02）。
begin;
insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,tracking_no,inspected_at,asin,condition,planned_price)
select 997901,(select id from app.staff where code='AA'),(select id from app.staff where code='DD'),current_date-10,'Receipt price follow fixture',1000,'ヤフオク','FBA2','fixture',now(),'B000000001','非常に良い',21980;
insert into app.amazon_listing_submissions(request_id,item_id,requested_by,sku,asin,sales_channel,account_id,seller_id,price,item_condition,description,work_completed_on,state,created_at)
select x.rid,i.id,(select user_id from app.profiles p join app.staff s on s.id=p.staff_id where s.code='AA'),i.sku,i.asin,i.sales_channel,'amazon-2','A3E7BXJWH9TP11',23150,i.condition::text,coalesce(i.description,''),current_date-1,x.st,x.at
from app.items i, (values('99790100-0000-4000-8000-000000000001'::uuid,'failed',now()-interval '2 days'),('99790100-0000-4000-8000-000000000002'::uuid,'accepted',now()-interval '1 day')) x(rid,st,at)
where i.lot_seq=997901;
do $$
declare v_item uuid; v_sku text; r record;
begin
  select id, sku into v_item, v_sku from app.items where lot_seq=997901;
  if has_function_privilege('anon','app.sync_listing_receipt_price_from_follow()','execute') then raise exception 'callable by browser'; end if;
  -- 失敗の記録では記録しない
  insert into app.amazon_price_follow(item_id,sku,account_id,price,last_error) values(v_item,v_sku,'amazon-2',21980,'Amazonが受け付けない');
  if exists(select 1 from app.amazon_listing_submissions where item_id=v_item and followed_price is not null) then raise exception 'failed follow recorded'; end if;
  -- 予定販売価格と違う値では記録しない
  update app.amazon_price_follow set price=22000,last_error=null where item_id=v_item;
  if exists(select 1 from app.amazon_listing_submissions where item_id=v_item and followed_price is not null) then raise exception 'mismatched follow recorded'; end if;
  -- 予定販売価格と同じ値が確認されたら、いちばん新しい有効な受付だけに記録し、元の価格は残す
  update app.amazon_price_follow set price=21980 where item_id=v_item;
  select * into r from app.amazon_listing_submissions where request_id='99790100-0000-4000-8000-000000000002';
  if r.followed_price is distinct from 21980 or r.price<>23150 then raise exception 'latest receipt not followed correctly: % %', r.followed_price, r.price; end if;
  if exists(select 1 from app.amazon_listing_submissions where request_id='99790100-0000-4000-8000-000000000001' and followed_price is not null) then raise exception 'inactive receipt was changed'; end if;
  -- 出品完了の照合が followed_price を使う（定義に組み込まれている）
  if position('coalesce(s.followed_price,s.price)=i.planned_price' in pg_get_functiondef('app.perform_inventory_action(uuid,text,app.item_status,text,uuid)'::regprocedure))=0 then
    raise exception 'listing completion does not use followed_price'; end if;
end $$;
rollback;
