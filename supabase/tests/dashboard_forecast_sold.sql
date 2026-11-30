-- ダッシュボードの今月仕入の見込利益：売れた商品は実際の利益だけで数える（振込想定を二重に足さない）。
begin;
do $test$
declare forecast jsonb;
begin
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=(select id from app.staff where code='AA') limit 1),true);
 insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,planned_price,planned_payout)
 values(990901,(select id from app.staff where code='AA'),(select id from app.staff where code='AA'),'2099-01-05','forecast sold fixture',10000,'ヤフオク','FBA2',20000,17000);
 update app.items set status='販売済', sold_on='2099-01-20', sold_price=20000, payout_amount=17000 where lot_seq=990901;
 -- 売れていない商品：振込想定−仕入。
 insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,planned_price,planned_payout)
 values(990902,(select id from app.staff where code='AA'),(select id from app.staff where code='AA'),'2099-01-06','forecast unsold fixture',8000,'ヤフオク','FBA2',15000,12000);
 forecast := app.read_dashboard_purchase_forecast('2099-01-01');
 if (forecast->>'all')::bigint <> 7000 + 4000 then
   raise exception 'Sold item double counted in purchase forecast: %', forecast;
 end if;
end $test$;
rollback;
