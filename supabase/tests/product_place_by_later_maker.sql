begin;

-- 2026-12-02：メーカーを後から入れた・変えた商品は、そのメーカーのまとまりの最後へ移る。見えない文字は除く。
insert into app.products(asin, product_no, maker) values
  ('BLMKTEST01', 900001, 'Latemakera'),
  ('BLMKTEST02', 900002, 'Latemakera'),
  ('BLMKTEST03', 900003, 'Latemakerb'),
  ('BLMKTEST04', 900004, 'Latemakerb');
-- メーカー空欄で登録すると末尾
insert into app.products(asin, model_no, maker) values ('BLMKTEST05', E'‎ZZ-LATE1', null);
insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,product_id,product_no)
select 'メルカリ','late-maker-fixture','https://jp.mercari.com/item/late-maker-fixture','fixture','fixture',id,product_no
from app.products where asin = 'BLMKTEST03';

do $test$
declare got text; top integer;
begin
  if (select model_no from app.products where asin = 'BLMKTEST05') <> 'ZZ-LATE1' then
    raise exception 'invisible characters must be removed from model_no';
  end if;
  top := (select max(product_no) from app.products);
  if (select product_no from app.products where asin = 'BLMKTEST05') <> top then
    raise exception 'blank maker must be appended';
  end if;

  -- 後からメーカーを入れると、そのメーカーの最後（BLMKTEST02の次）へ移り、後ろはずれる
  update app.products set maker = E'‎LatemakerA' where asin = 'BLMKTEST05';
  select string_agg(asin || '=' || product_no, ',' order by product_no) into got
    from app.products where asin like 'BLMKTEST%';
  if got is distinct from 'BLMKTEST01=900001,BLMKTEST02=900002,BLMKTEST05=900003,BLMKTEST03=900004,BLMKTEST04=900005' then
    raise exception 'later maker placement wrong: %', got;
  end if;
  if (select maker from app.products where asin = 'BLMKTEST05') <> 'LatemakerA' then
    raise exception 'invisible characters must be removed from maker';
  end if;
  if (select product_no from app.marketplace_purchase_drafts where marketplace_item_id = 'late-maker-fixture') <> 900004 then
    raise exception 'purchase draft product_no must follow the product';
  end if;

  -- すでに同じメーカーの隣にいるときは動かさない（大文字小文字だけの変更）
  update app.products set maker = 'LATEMAKERA' where asin = 'BLMKTEST01';
  if (select product_no from app.products where asin = 'BLMKTEST01') <> 900001 then
    raise exception 'same maker group must not move';
  end if;

  -- 別のメーカーへ変えると、そのメーカーの最後へ移る（前から後ろへ）
  update app.products set maker = 'Latemakerb' where asin = 'BLMKTEST01';
  select string_agg(asin || '=' || product_no, ',' order by product_no) into got
    from app.products where asin like 'BLMKTEST%';
  if got is distinct from 'BLMKTEST02=900001,BLMKTEST05=900002,BLMKTEST03=900003,BLMKTEST04=900004,BLMKTEST01=900005' then
    raise exception 'maker change placement wrong: %', got;
  end if;

  -- 同じ文で2件のメーカーを変えても、それぞれ正しく入る
  update app.products set maker = 'Latemakera' where asin in ('BLMKTEST03','BLMKTEST04');
  select string_agg(asin || '=' || product_no, ',' order by product_no) into got
    from app.products where asin like 'BLMKTEST%';
  -- 03・04 はどちらも同じメーカー（05）の隣になるので動かない
  if got is distinct from 'BLMKTEST02=900001,BLMKTEST05=900002,BLMKTEST03=900003,BLMKTEST04=900004,BLMKTEST01=900005' then
    raise exception 'multi-row maker change wrong: %', got;
  end if;
  if (select count(distinct product_no) from app.products where asin like 'BLMKTEST%') <> 5 then
    raise exception 'product numbers must stay unique';
  end if;
end $test$;

rollback;
