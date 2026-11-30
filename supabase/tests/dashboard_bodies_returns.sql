-- ダッシュボード：仕入数は本体だけ。Amazon返送依頼はメルカリ前提の振込額で見込む。
begin;
do $test$
declare body uuid; returned app.items; me uuid := (select id from app.staff where code='AA');
begin
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=me limit 1),true);
 insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,planned_price,planned_payout)
 values(990911,me,me,'2099-02-05','bodies fixture',10000,'ヤフオク','FBA2',20000,17000) returning id into body;
 insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,is_accessory,parent_item_id)
 values(990911,me,me,'2099-02-06','リモコン',2000,'メルカリ','FBA2',true,body);
 if (select "仕入数" from app.v_monthly_summary where month='2099-02-01') <> 1 then
   raise exception 'Accessories counted as purchases';
 end if;
 if (select "仕入金額" from app.v_monthly_summary where month='2099-02-01') <> 12000 then
   raise exception 'Purchase amount must include accessories';
 end if;
 update app.items set status='Amazon返送依頼' where id=body;
 select * into returned from app.items where id=body;
 -- メルカリ前提：20,000円×80%＝16,000円から手数料10%（1,600円）を引く（送料の決まりが無いので0円）。
 if app.dashboard_stock_payout(returned) <> 14400 then
   raise exception 'Returned item not valued as Mercari: %', app.dashboard_stock_payout(returned);
 end if;
 update app.items set status='商品登録前' where id=body;
 select * into returned from app.items where id=body;
 if app.dashboard_stock_payout(returned) <> 17000 then
   raise exception 'Normal FBA item must keep planned payout';
 end if;
end $test$;
rollback;
