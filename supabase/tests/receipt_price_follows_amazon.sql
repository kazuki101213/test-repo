-- 価格合わせがAmazonの価格を今の予定販売価格に直したときだけ、出品受付の価格がそろうこと（2026-12-02）。
begin;
insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,tracking_no,inspected_at,asin,condition,planned_price)
select 997901,(select id from app.staff where code='AA'),(select id from app.staff where code='DD'),current_date-10,'Receipt price follow fixture',1000,'ヤフオク','FBA2','fixture',now(),'B000000001','非常に良い',21980;
insert into app.amazon_listing_submissions(request_id,item_id,requested_by,sku,asin,sales_channel,account_id,seller_id,price,item_condition,description,work_completed_on,state)
select gen_random_uuid(),i.id,(select user_id from app.profiles p join app.staff s on s.id=p.staff_id where s.code='AA'),i.sku,i.asin,i.sales_channel,'amazon-2','A3E7BXJWH9TP11',23150,i.condition::text,coalesce(i.description,''),current_date-1,'accepted'
from app.items i where i.lot_seq=997901;
do $$
declare v_item uuid; v_sku text; p bigint;
begin
  select id, sku into v_item, v_sku from app.items where lot_seq=997901;
  if has_function_privilege('anon','app.sync_listing_receipt_price_from_follow()','execute') then raise exception 'callable by browser'; end if;
  -- 失敗の記録では変えない
  insert into app.amazon_price_follow(item_id,sku,account_id,price,last_error) values(v_item,v_sku,'amazon-2',21980,'Amazonが受け付けない');
  select price into p from app.amazon_listing_submissions where item_id=v_item; if p<>23150 then raise exception 'failed follow changed receipt'; end if;
  -- 予定販売価格と違う値では変えない
  update app.amazon_price_follow set price=22000,last_error=null where item_id=v_item;
  select price into p from app.amazon_listing_submissions where item_id=v_item; if p<>23150 then raise exception 'mismatched follow changed receipt'; end if;
  -- 予定販売価格と同じ値が確認されたら合わせる
  update app.amazon_price_follow set price=21980 where item_id=v_item;
  select price into p from app.amazon_listing_submissions where item_id=v_item; if p<>21980 then raise exception 'receipt price was not synced: %', p; end if;
end $$;
rollback;
