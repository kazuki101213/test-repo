-- 2026-12-12：出品名の型番の途中に空白があっても商品リストの型番と一致させる（BDZ-ZW 1700 → BDZ-ZW1700）。
begin;
insert into app.products(asin,model_no,list_price,payout_estimate) values('BSPACE0001','QZX-ZW1700',27980,24455),('BSPACE0002','QZXSONY1TB',1000,800);
do $$begin
 if (select model_no from app.purchase_text_product_match('かなり綺麗 1TB リモコン美品 SONY QZX-ZW 1700')) is distinct from 'QZX-ZW1700' then raise exception 'space inside model not matched';end if;
 if (select model_no from app.purchase_text_product_match('SONY QZX-ZW1700 本体')) is distinct from 'QZX-ZW1700' then raise exception 'plain model not matched';end if;
 if (select model_no from app.purchase_text_product_match('QZX-ZW 1800 本体')) is not null then raise exception 'different model matched';end if;
 if (select model_no from app.purchase_text_product_match('リモコン 1700円')) is not null then raise exception 'price matched as model';end if;
 if (select model_no from app.purchase_text_product_match('QZXSONY 1TB 本体')) is not null then raise exception 'capacity joined without hyphen';end if;
end$$;
rollback;
