-- 商品リストのAmazon販売価格は、売上¥0の販売を平均・件数に含めない（2026-12-08）。
begin;
set local role authenticated;
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
insert into app.products(asin,model_no,maker) values('BZERO00001','zero sale fixture','SONY'),('BZERO00002','zero only fixture','SONY');
insert into app.items(sku,lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,tracking_no,product_id,sold_on,sold_price,payout_amount)
select v.sku,v.lot,(select id from app.staff where code='AA'),(select id from app.staff where code='HH'),date '2026-01-01','zero sale fixture',1000,'ヤフオク',v.ch::app.sales_channel,'123456',(select id from app.products where asin=v.asin),v.sold,v.price,v.price
from (values
 ('994001-AAHH-20260101-1000',994001,'BZERO00001','FBA',date '2026-01-10',10000),
 ('994002-AAHH-20260101-1000',994002,'BZERO00001','FBA',date '2026-03-10',0),
 ('994003-AAHH-20260101-1000',994003,'BZERO00001','自己発送',date '2026-02-10',20000),
 ('994004-AAHH-20260101-1000',994004,'BZERO00002','FBA',date '2026-02-10',0)
) v(sku,lot,asin,ch,sold,price);
do $$declare p jsonb;begin
 p:=app.product_sale_summaries(array[(select id from app.products where asin='BZERO00001')]);
 if (p->0->>'history_count')::int<>3 then raise exception '販売履歴の件数が変わった: %',p;end if;
 if (p->0->>'amazon_count')::int<>2 or (p->0->>'amazon_average')::int<>15000 then raise exception '売上¥0が平均に入っている: %',p;end if;
 p:=app.product_sale_summaries(array[(select id from app.products where asin='BZERO00002')]);
 if (p->0->>'amazon_count')::int<>0 or (p->0->>'amazon_average') is not null then raise exception '売上¥0だけの商品に平均が出ている: %',p;end if;
end $$;
rollback;
