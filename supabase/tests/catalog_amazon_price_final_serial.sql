-- 商品リストのAmazon販売価格は、A系統・B系統がある通し番号は最後の商品だけを数える（2026-12-08）。
begin;
set local role authenticated;
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
insert into app.products(asin,model_no,maker) values('BFINAL0001','final serial fixture','SONY');
-- 993001：元の番号はFBAで売れて返品、993001a もFBAで売れた（a だけ数える）
-- 993002：元の番号はFBAで売れて返品、993002a はヤフオクで売れた（どちらも数えない）
-- 993003：系統なし（そのまま数える）
insert into app.items(sku,lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,tracking_no,product_id,sold_on,sold_price,payout_amount)
select v.sku,v.lot,(select id from app.staff where code='AA'),(select id from app.staff where code='HH'),v.bought,'final serial fixture',1000,'ヤフオク',v.ch::app.sales_channel,'123456',(select id from app.products where asin='BFINAL0001'),v.sold,v.price,v.price
from (values
 ('993001-AAHH-20260101-1000',993001,date '2026-01-01','FBA',date '2026-01-10',10000),
 ('993001a-AAHH-20260201-1000',993001,date '2026-02-01','FBA',date '2026-02-10',20000),
 ('993002-AAHH-20260101-1000',993002,date '2026-01-01','FBA',date '2026-02-20',50000),
 ('993002a-AAHH-20260301-1000',993002,date '2026-03-01','ヤフオク',date '2026-03-10',7000),
 ('993003-AAHH-20260101-1000',993003,date '2026-01-01','FBA',date '2026-01-05',30000)
) v(sku,lot,bought,ch,sold,price);
do $$declare p jsonb;begin
 p:=app.product_sale_summaries(array[(select id from app.products where asin='BFINAL0001')]);
 if (p->0->>'history_count')::int<>5 then raise exception '販売履歴の件数が変わった: %',p;end if;
 if (p->0->>'amazon_count')::int<>2 or (p->0->>'amazon_average')::int<>25000 then raise exception '最後の商品だけの平均になっていない: %',p;end if;
end $$;
rollback;
