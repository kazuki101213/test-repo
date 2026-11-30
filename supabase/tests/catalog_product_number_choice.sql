-- 登録前に品番を出せること、登録した商品の品番を好きな番号へ移せること。
begin;
do $test$
declare owner uuid; a uuid; b uuid; c uuid; d uuid; got text; n integer;
begin
 select id into owner from app.staff where code='AA';
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=owner limit 1),true);
 insert into app.products(asin, product_no, maker, model_no) values
  ('BPNOTEST01', 900001, 'Pnomakera', 'PNO-1'),
  ('BPNOTEST02', 900002, 'Pnomakerb', 'PNO-2'),
  ('BPNOTEST03', 900003, 'Pnomakerc', 'PNO-3');
 select owner_staff_id into owner from app.products where asin='BPNOTEST01';
 select id into a from app.products where asin='BPNOTEST01';
 select id into b from app.products where asin='BPNOTEST02';
 select id into c from app.products where asin='BPNOTEST03';
 -- 予告の番号は、実際に登録したときの番号と同じ。
 n := app.preview_product_catalog_number(owner, 'PNO-1', 'Pnomakera');
 insert into app.products(asin, maker, model_no) values ('BPNOTEST04', 'Pnomakera', 'PNO-1') returning id into d;
 if (select product_no from app.products where id=d) <> n then raise exception 'Preview % differs from assigned %', n, (select product_no from app.products where id=d); end if;
 if n <> 900002 then raise exception 'Same model must follow: %', n; end if;
 -- 後ろへ移す：間は1つずつ前へ詰まる。
 perform app.move_product_catalog_number(d, 900004);
 select string_agg(asin||'='||product_no, ',' order by product_no) into got from app.products where asin like 'BPNOTEST%';
 if got <> 'BPNOTEST01=900001,BPNOTEST02=900002,BPNOTEST03=900003,BPNOTEST04=900004' then raise exception 'Move back wrong: %', got; end if;
 -- 前へ移す：間は1つずつ後ろへずれる。
 perform app.move_product_catalog_number(d, 900001);
 select string_agg(asin||'='||product_no, ',' order by product_no) into got from app.products where asin like 'BPNOTEST%';
 if got <> 'BPNOTEST04=900001,BPNOTEST01=900002,BPNOTEST02=900003,BPNOTEST03=900004' then raise exception 'Move forward wrong: %', got; end if;
 -- 最後より大きい番号は最後に。
 if app.move_product_catalog_number(d, 999999999) <> (select max(product_no) from app.products where owner_staff_id=owner) then raise exception 'Clamp failed'; end if;
 begin perform app.move_product_catalog_number(d, 0); raise exception 'Zero accepted';
 exception when sqlstate '22023' then null; end;
end $test$;
rollback;
