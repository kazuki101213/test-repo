-- 2026-12-09 ユーザー指示：商品リストの「仕入れ目標金額」の右に、今の販売先がAmazon（FBA・自己発送）の在庫数を出す。
-- 在庫＝付属品でなく、まだ売れていない（sold_on が空）、状態が 受取前・検品中・商品登録前・出品中 のもの。
-- 取引中（注文が入った）・返品処理・Amazon返送依頼（Amazonから戻す）は Amazon の在庫に数えない。
-- 商品との結び付きは販売履歴（history_count）と同じ決まり。
create or replace function app.product_sale_summaries(p_product_ids uuid[])
returns jsonb
language sql
stable
set search_path to 'pg_catalog', 'app'
as $function$
 with linked as (
 select p.id product_id,i.id,i.sold_on,i.sold_price,i.sales_channel,i.status,i.is_accessory from app.products p join app.items i on i.product_id=p.id or (i.product_id is null and (i.asin=p.asin AND ((NOT (EXISTS ( SELECT 1 FROM app.products dup WHERE ((dup.asin = p.asin) AND (dup.id <> p.id))))) OR (p.id = app.catalog_product_for_item(i.id, (i.asin)::text)))))
 where p.id=any(p_product_ids) and not i.is_accessory
 ),sales as (
 select product_id,id,sold_on,sold_price,sales_channel from linked where sold_on is not null
 ),amazon as(select *,row_number() over(partition by product_id order by sold_on desc,id) n from sales where app.sales_channel_family(sales_channel) in ('FBA','自己発送') and sold_price is not null and sold_price > 0 and not app.item_has_later_serial(sales.id)
 ),stock as(select product_id,count(*) n from linked where sold_on is null and app.sales_channel_family(sales_channel) in ('FBA','自己発送') and status::text in ('受取前','検品中','商品登録前','出品中') group by product_id)
 select coalesce(jsonb_agg(jsonb_build_object('product_id',p.id,'history_count',(select count(*) from sales s where s.product_id=p.id),'amazon_count',(select count(*) from amazon a where a.product_id=p.id and n<=3),'amazon_average',(select floor(avg(sold_price)+0.5) from amazon a where a.product_id=p.id and n<=3),'amazon_stock',coalesce((select n from stock where stock.product_id=p.id),0))),'[]'::jsonb)
 from app.products p where p.id=any(p_product_ids) and auth.uid() is not null
$function$;
