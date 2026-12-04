-- 2026-12-04 商品情報の編集で品番を、ほかの商品が使っている番号に変えても保存でき、間がずれること。
begin;
do $test$
declare owner uuid; a uuid; b uuid; c uuid; d uuid; v uuid; got text;
begin
 select id into owner from app.staff where code='AA';
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=owner limit 1),true);
 insert into app.products(asin, product_no, variant_no, maker, model_no) values
  ('BMVTEST001', 910001, 1, 'Mvmaker', 'MV-1'),
  ('BMVTEST002', 910002, 1, 'Mvmaker', 'MV-2'),
  ('BMVTEST003', 910003, 1, 'Mvmaker', 'MV-3'),
  ('BMVTEST004', 910004, 1, 'Mvmaker', 'MV-4'),
  ('BMVTEST005', 910004, 2, 'Mvmaker', 'MV-4');
 select owner_staff_id into owner from app.products where asin='BMVTEST001';
 select id into a from app.products where asin='BMVTEST001';
 select id into d from app.products where asin='BMVTEST004';
 select id into v from app.products where asin='BMVTEST005';
 -- 後ろの商品を前の番号へ（例：361 UBP-X800 → 138）：その番号に入り、間は1つずつ後ろへ。通りも一緒に動く。
 update app.products set product_no=910002 where id=d;
 select string_agg(asin||'='||product_no||'-'||variant_no, ',' order by product_no, variant_no) into got from app.products where asin like 'BMVTEST%';
 if got <> 'BMVTEST001=910001-1,BMVTEST004=910002-1,BMVTEST005=910002-2,BMVTEST002=910003-1,BMVTEST003=910004-1' then raise exception 'Move forward wrong: %', got; end if;
 -- 前の商品を後ろの番号へ：間は1つずつ前へ詰まる。
 update app.products set product_no=910004 where id=a;
 select string_agg(asin||'='||product_no||'-'||variant_no, ',' order by product_no, variant_no) into got from app.products where asin like 'BMVTEST%';
 if got <> 'BMVTEST004=910001-1,BMVTEST005=910001-2,BMVTEST002=910002-1,BMVTEST003=910003-1,BMVTEST001=910004-1' then raise exception 'Move back wrong: %', got; end if;
 -- ほかの項目と一緒に変えても保存できる（商品情報の編集画面と同じ）
 update app.products set product_no=910003, maker='Mvmaker', genre='家電＆カメラ' where id=d;
 select string_agg(asin||'='||product_no||'-'||variant_no, ',' order by product_no, variant_no) into got from app.products where asin like 'BMVTEST%';
 if got <> 'BMVTEST002=910001-1,BMVTEST003=910002-1,BMVTEST004=910003-1,BMVTEST005=910003-2,BMVTEST001=910004-1' then raise exception 'Move with other fields wrong: %', got; end if;
 -- 空いている番号へは今までどおりそのまま
 update app.products set product_no=910010 where id=a;
 if (select product_no from app.products where id=a)<>910010 then raise exception 'Free number move wrong'; end if;
 -- 仕入れリストの品番の控えも新しい番号になる（控えがある場合）
 if exists (select 1 from app.marketplace_purchase_drafts dr join app.products p on p.id=dr.product_id
             where p.asin like 'BMVTEST%' and dr.product_no is distinct from p.product_no) then
  raise exception 'Purchase draft numbers not synced';
 end if;
 -- 既にある移動の仕組み（拡張機能の品番変更）も今までどおり
 perform app.move_product_catalog_number(a, 910001);
 select string_agg(asin||'='||product_no||'-'||variant_no, ',' order by product_no, variant_no) into got from app.products where asin like 'BMVTEST%';
 if got not like 'BMVTEST001=910001-1,BMVTEST002=910002-1,BMVTEST003=910003-1,BMVTEST004=910004-1,BMVTEST005=910004-2%' then raise exception 'RPC move wrong: %', got; end if;
end $test$;
rollback;
