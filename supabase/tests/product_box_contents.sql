-- 2027-01-01：商品リストの付属品。入札の表に出す文と、画面から書き換えられないこと。
begin;
do $$
declare p uuid; t text;
begin
  insert into app.products(asin, model_no, maker, genre, turnover) values ('B0BOXTEST1', 'BOX-TEST', 'SONY', '家電＆カメラ', '低') returning id into p;
  insert into app.product_box_contents(product_id, status, accessories, source_url, checked_on)
    values (p, 'ok', array['ケース', 'USBケーブル×2'], 'https://example.com/m.pdf', '2027-01-01') returning sheet_text into t;
  if t <> 'ケース、USBケーブル×2' then raise exception '文が違う: %', t; end if;
  update app.product_box_contents set status = 'partial' where product_id = p returning sheet_text into t;
  if t <> 'ケース、USBケーブル×2（一部だけ確認）' then raise exception '一部だけの文が違う: %', t; end if;
  update app.product_box_contents set accessories = '{}' where product_id = p returning sheet_text into t;
  if t <> '未確認' then raise exception '一部だけで空の文が違う: %', t; end if;
  update app.product_box_contents set status = 'ok' where product_id = p returning sheet_text into t;
  if t <> '付属品なし' then raise exception '付属品なしの文が違う: %', t; end if;
  update app.product_box_contents set status = 'not_found', source_url = null where product_id = p returning sheet_text into t;
  if t <> '未確認' then raise exception '未確認の文が違う: %', t; end if;
  begin
    update app.product_box_contents set status = 'ok' where product_id = p;
    raise exception '出典なしで確認済みにできた';
  exception when check_violation then null;
  end;
  if has_table_privilege('authenticated', 'app.product_box_contents', 'insert')
    or has_table_privilege('authenticated', 'app.product_box_contents', 'update')
    or has_table_privilege('authenticated', 'app.product_box_contents', 'delete')
    or has_table_privilege('anon', 'app.product_box_contents', 'select') then raise exception '権限が広すぎる'; end if;
  if not has_table_privilege('authenticated', 'app.product_box_contents', 'select') then raise exception '読めない'; end if;
  delete from app.products where id = p;
  if exists (select 1 from app.product_box_contents where product_id = p) then raise exception '商品を消しても残った'; end if;
end $$;
rollback;
