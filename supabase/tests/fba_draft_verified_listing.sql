-- 2026-12-09：Amazonで出品を確認できていない（最新の受付が verified 以外の）商品は、FBA納品の下書きに入れない。
begin;
insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,asin,condition,cost_amount,marketplace,sales_channel,status,inspected_at)
select n,(select id from app.staff where code='AA'),(select id from app.staff where code='DD'),
 current_date-10,'FBA verified listing fixture','B000000002','非常に良い',100,'ヤフオク','FBA2','商品登録前',now()
from generate_series(998691,998699) n;
insert into app.amazon_listing_submissions(request_id,item_id,requested_by,sku,asin,sales_channel,account_id,seller_id,price,item_condition,description,work_completed_on,state,verified_at,note)
select gen_random_uuid(),i.id,'11111111-1111-1111-1111-111111111111',i.sku,i.asin,i.sales_channel,'amazon-2','A3E7BXJWH9TP11',1000,i.condition::text,'',current_date-1,
 case when i.lot_seq=998691 then 'verified' else 'accepted' end,
 case when i.lot_seq=998691 then clock_timestamp() end,
 case when i.lot_seq=998692 then '18503：この商品には他にも出品制限事項があります。' else 'Amazon受付済み・登録結果を確認中' end
from app.items i where i.lot_seq in (998691,998692,998694);
-- 998695：古い受付は確認済みだが、新しい受付が未確認（最新で判定して止める）。998696：古い未確認の後に確認済み（通す）。
insert into app.amazon_listing_submissions(request_id,item_id,requested_by,sku,asin,sales_channel,account_id,seller_id,price,item_condition,description,work_completed_on,state,verified_at,note,created_at)
select gen_random_uuid(),i.id,'11111111-1111-1111-1111-111111111111',i.sku,i.asin,i.sales_channel,'amazon-2','A3E7BXJWH9TP11',1000,i.condition::text,'',current_date-1,
 x.state,case when x.state='verified' then clock_timestamp() end,'',now()-x.age
from app.items i cross join (values
 (998695,'verified',interval '2 days'),(998695,'failed',interval '1 day'),
 (998696,'failed',interval '2 days'),(998696,'verified',interval '1 day')) x(lot,state,age)
where i.lot_seq=x.lot;
-- 998697：未確認で、照合用のメモが残っている（理由として出さない）。
insert into app.amazon_listing_submissions(request_id,item_id,requested_by,sku,asin,sales_channel,account_id,seller_id,price,item_condition,description,work_completed_on,state,note)
select gen_random_uuid(),i.id,'11111111-1111-1111-1111-111111111111',i.sku,i.asin,i.sales_channel,'amazon-2','A3E7BXJWH9TP11',1000,i.condition::text,'',current_date-1,'accepted','AmazonASIN再確認:{"x":1}'
from app.items i where i.lot_seq=998697;
-- 998698：送信時に断られた（failed、前置き付きのメモ）。998699：コードだけの理由。
insert into app.amazon_listing_submissions(request_id,item_id,requested_by,sku,asin,sales_channel,account_id,seller_id,price,item_condition,description,work_completed_on,state,note)
select gen_random_uuid(),i.id,'11111111-1111-1111-1111-111111111111',i.sku,i.asin,i.sales_channel,'amazon-2','A3E7BXJWH9TP11',1000,i.condition::text,'',current_date-1,
 case when i.lot_seq=998698 then 'failed' else 'accepted' end,
 case when i.lot_seq=998698 then 'Amazonの商品登録にエラーがあります。8541：出品できません' else '90220' end
from app.items i where i.lot_seq in (998698,998699);
-- 998694：受付は未確認だが、前にAmazonへ納品したことがある（再納品）。
insert into app.fba_inbound_plans(account,staff_id,name,created_by,stage,amazon_id)
select 'FBA2',id,'prior verified fixture','11111111-1111-1111-1111-111111111111','cancelled','wf-prior-998694' from app.staff where code='DD';
insert into app.fba_inbound_items(plan_id,item_id,sku,asin,title,condition,sales_channel,released_at)
select p.id,i.id,i.sku,i.asin,i.title,i.condition::text,i.sales_channel,now()
from app.items i join app.fba_inbound_plans p on p.amazon_id='wf-prior-998694' where i.lot_seq=998694;

do $$
declare ok_items uuid[]; blocked uuid[]; draft uuid; message text;
begin
 -- 確認済み・受付なし・再納品は今までどおり入る。
 select array_agg(id order by lot_seq) into ok_items from app.items where lot_seq in (998691,998693,998694);
 draft:=app.create_fba_inbound_draft('11111111-1111-1111-1111-111111111111',ok_items);
 if (select count(*) from app.fba_inbound_items where plan_id=draft)<>3 then raise exception 'Verified, unsubmitted and re-sent items must still be drafted'; end if;
 -- 未確認の受付がある商品は、理由（出品制限）を付けて止める。
 select array_agg(id) into blocked from app.items where lot_seq=998692;
 begin
  perform app.create_fba_inbound_draft('11111111-1111-1111-1111-111111111111',blocked);
  raise exception 'Unverified listing was drafted';
 exception when invalid_parameter_value then
  get stacked diagnostics message=message_text;
  if message not like '%出品を確認できていない%' or message not like '%18503%' then raise exception 'Unclear message: %',message; end if;
 end;
 select array_agg(id) into blocked from app.items where lot_seq=998695;
 begin
  perform app.create_fba_inbound_draft('11111111-1111-1111-1111-111111111111',blocked);
  raise exception 'Newest unverified receipt was ignored';
 exception when invalid_parameter_value then
  get stacked diagnostics message=message_text;
  if message not like '%出品を確認できていない%' then raise exception 'Unclear message: %',message; end if;
 end;
 select array_agg(id) into blocked from app.items where lot_seq=998697;
 begin
  perform app.create_fba_inbound_draft('11111111-1111-1111-1111-111111111111',blocked);
  raise exception 'Unverified listing with audit note was drafted';
 exception when invalid_parameter_value then
  get stacked diagnostics message=message_text;
  if message not like '%出品を確認できていない%' or message like '%AmazonASIN再確認%' then raise exception 'Audit note leaked or unclear: %',message; end if;
 end;
 select array_agg(id order by lot_seq) into blocked from app.items where lot_seq in (998698,998699);
 begin
  perform app.create_fba_inbound_draft('11111111-1111-1111-1111-111111111111',blocked);
  raise exception 'Rejected listings were drafted';
 exception when invalid_parameter_value then
  get stacked diagnostics message=message_text;
  if message not like '%（8541：出品できません）%' or message not like '%（90220）%' or message like '%前置き%' or message like '%エラーがあります。8541%' then raise exception 'Rejection reasons not shown: %',message; end if;
 end;
 select array_agg(id) into ok_items from app.items where lot_seq=998696;
 draft:=app.create_fba_inbound_draft('11111111-1111-1111-1111-111111111111',ok_items);
 if (select count(*) from app.fba_inbound_items where plan_id=draft)<>1 then raise exception 'Newest verified receipt must be drafted'; end if;
 if exists(select 1 from app.fba_inbound_items f join app.items i on i.id=f.item_id where i.lot_seq=998692) then
  raise exception 'Blocked draft left rows behind';
 end if;
end $$;
rollback;
