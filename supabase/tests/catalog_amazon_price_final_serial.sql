-- 商品リストのAmazon販売価格は、A系統・B系統がある通し番号は最後の商品だけを数える（2026-12-08）。
begin;
set local role authenticated;
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
insert into app.products(asin,model_no,maker) values('BFINAL0001','final serial fixture','SONY');
-- 993001：元の番号はFBAで売れて返品、993001a もFBAで売れた（a だけ数える）
-- 993002：元の番号はFBAで売れて返品、993002a はヤフオクで売れた（どちらも数えない）
-- 993003：系統なし（そのまま数える）
-- 993004：元→a→b とすべてFBA（b だけ数える）
insert into app.items(sku,lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,tracking_no,product_id,sold_on,sold_price,payout_amount)
select v.sku,v.lot,(select id from app.staff where code='AA'),(select id from app.staff where code='HH'),v.bought,'final serial fixture',1000,'ヤフオク',v.ch::app.sales_channel,'123456',(select id from app.products where asin='BFINAL0001'),v.sold,v.price,v.price
from (values
 ('993001-AAHH-20260101-1000',993001,date '2026-01-01','FBA',date '2026-01-10',10000),
 ('993001a-AAHH-20260201-1000',993001,date '2026-02-01','FBA',date '2026-02-10',20000),
 ('993002-AAHH-20260101-1000',993002,date '2026-01-01','FBA',date '2026-02-20',50000),
 ('993002a-AAHH-20260301-1000',993002,date '2026-03-01','ヤフオク',date '2026-03-10',7000),
 ('993003-AAHH-20260101-1000',993003,date '2026-01-01','FBA',date '2026-01-05',30000),
 ('993004-AAHH-20260101-1000',993004,date '2026-01-01','FBA',date '2026-01-02',9000),
 ('993004a-AAHH-20260301-1000',993004,date '2026-03-01','FBA',date '2026-03-15',8000),
 ('993004b-AAHH-20260401-1000',993004,date '2026-04-01','FBA',date '2026-04-10',40000)
) v(sku,lot,bought,ch,sold,price);
do $$declare p jsonb;begin
 p:=app.product_sale_summaries(array[(select id from app.products where asin='BFINAL0001')]);
 if (p->0->>'history_count')::int<>8 then raise exception '販売履歴の件数が変わった: %',p;end if;
 if (p->0->>'amazon_count')::int<>3 or (p->0->>'amazon_average')::int<>30000 then raise exception '最後の商品だけの平均になっていない: %',p;end if;
end $$;
-- 後継の確認は見える範囲の制限を受けない（担当外の後継も見落とさない）。匿名では使えない。
do $$begin
 if not exists(select 1 from pg_proc where oid='app.item_has_later_serial(uuid)'::regprocedure and prosecdef) then raise exception '後継の確認がRLSの影響を受ける';end if;
 if has_function_privilege('anon','app.item_has_later_serial(uuid)','EXECUTE') then raise exception '匿名で後継を確認できる';end if;
 if exists(select 1 from pg_proc where oid='app.product_sale_summaries(uuid[])'::regprocedure and prosecdef) then raise exception '集計がRLSを越えている';end if;
end $$;
-- 担当外の商品は直接呼んでも分からない（納品担当者DDとして、担当外の993001と担当の993002を聞く）。
reset role;
update app.items set deliverer_id=(select id from app.staff where code='DD') where sku like '993002%';
set local role authenticated;
do $$begin
 perform set_config('request.jwt.claim.sub',(select p.user_id::text from app.staff s join app.profiles p on p.staff_id=s.id where s.code='DD'),true);
 if app.current_role() in ('admin'::app.staff_role,'purchaser'::app.staff_role) then raise exception 'DD が納品担当者ではない';end if;
 if app.item_has_later_serial((select id from app.items where sku like '993001-%')) then raise exception '担当外の商品の後継が分かってしまう';end if;
 if not app.item_has_later_serial((select id from app.items where sku like '993002-%')) then raise exception '自分の担当の商品の後継が分からない';end if;
end $$;
rollback;
