-- アスクルのメールから経費に1回だけ入ること、CSVと両方動いても二重にならないことを確かめる（2026-12-29）。
begin;
do $$
declare
  t constant text := 'askul-test-token';
  v_card uuid; v_staff uuid; n integer; r record; v_rows jsonb; v_pending jsonb;
  v_order jsonb := '[{"order_key":"TAAAAAAAAJXKOXUB","order_no":"2000000000000001","ordered_at":"2026-12-22T01:42:12Z","fee":0,"staff_id":null,
    "lines":[{"code":"640896","item":"プチプチ","price":2980,"quantity":2,"amount":5960,"staff_id":null}]}]';
begin
  delete from vault.secrets where name = 'card_bill_ingest_token';
  insert into vault.secrets (name, secret) values ('card_bill_ingest_token', t);
  select id into v_card from app.payment_cards where name = 'セゾンカード' and is_active;
  if v_card is null then insert into app.payment_cards (name) values ('セゾンカード') returning id into v_card; end if;
  select id into v_staff from app.staff where is_active limit 1;

  -- 権限：ブラウザからは呼べない・読めない。合言葉が違えば何も書かない
  for r in select p.oid::regprocedure f from pg_proc p where p.pronamespace = 'app'::regnamespace and p.proname in
    ('askul_mail_seen', 'askul_mail_people', 'record_askul_mail', 'pending_askul_shipments', 'import_askul_shipment', 'check_askul_mail_health', 'settle_askul_csv_shipments', 'assert_askul_mail_token')
  loop
    if has_function_privilege('authenticated', r.f, 'execute') or has_function_privilege('anon', r.f, 'execute') then raise exception '% はブラウザから呼べる', r.f; end if;
  end loop;
  if has_table_privilege('authenticated', 'app.askul_mail_orders', 'select') then raise exception '注文の表がブラウザから読める'; end if;
  begin
    perform app.record_askul_mail('違う', 'gmail:x', 'order', 's', now(), v_order);
    raise exception '合言葉が違っても記録できた';
  exception when insufficient_privilege then null; end;

  if jsonb_array_length(app.askul_mail_people(t)->'staff') <> (select count(*) from app.staff where is_active) then raise exception '担当者を読めない'; end if;

  -- 発送が先に来ても、注文が来るまで待つ
  perform app.record_askul_mail(t, 'gmail:ship1', 'shipment', '発送', now(), jsonb_build_object('order_key', 'TAAAAAAAAJXKOXUB', 'note_no', '81279751',
    'shipped_on', (now() at time zone 'Asia/Tokyo')::date, 'lines', '[{"code":"640896","quantity":2}]'::jsonb));
  if app.pending_askul_shipments(t) <> '[]' then raise exception '注文の無い発送が経費の対象になった'; end if;
  perform app.record_askul_mail(t, 'gmail:order1', 'order', '注文', now(), v_order);
  perform app.record_askul_mail(t, 'gmail:order1', 'order', '注文', now(), v_order);
  v_pending := app.pending_askul_shipments(t);
  if jsonb_array_length(v_pending) <> 1 or v_pending->0->'order'->'lines'->0->>'price' <> '2980' then raise exception '待ちの中身が違う: %', v_pending; end if;

  v_rows := jsonb_build_array(jsonb_build_object('key', '640896', 'name', 'プチプチ 1200mm×42m×2', 'amount', 5960, 'staff_id', v_staff, 'askul_item', 'プチプチ', 'askul_quantity', 2));
  if app.import_askul_shipment(t, '81279751', v_rows, null) <> 1 then raise exception '経費に入らない'; end if;
  if app.import_askul_shipment(t, '81279751', v_rows, null) <> 0 then raise exception '同じ発送が2回入った'; end if;
  select count(*) into n from app.expenses where memo = 'アスクル 81279751/640896' and amount = 5960 and card_id = v_card and staff_id = v_staff
    and category = '変動費' and incurred_on = (now() at time zone 'Asia/Tokyo')::date and askul_quantity = 2;
  if n <> 1 then raise exception '経費の中身が違う'; end if;

  -- 後からCSVを取り込んでも、同じ納品書番号は入らない。別の納品書番号と、アスクル以外の経費は入る
  insert into app.expenses (incurred_on, category, name, amount, card_id, memo, askul_item, askul_quantity)
  values (current_date, '変動費', 'CSVのプチプチ', 5960, v_card, 'アスクル 81279751/1', 'プチプチ', 2),
         (current_date, '変動費', 'CSVの別便', 100, v_card, 'アスクル 81279752/1', '別', 1),
         (current_date, '変動費', 'ほかの経費', 100, v_card, 'アスクル株式会社 81279751/1', null, null);
  if exists (select 1 from app.expenses where name = 'CSVのプチプチ') then raise exception 'CSVで二重に入った'; end if;
  if (select count(*) from app.expenses where name in ('CSVの別便', 'ほかの経費')) <> 2 then raise exception '関係のない経費まで止めた'; end if;

  -- メールから入れた経費を消しても、同じメール・同じCSVでは戻らない
  update app.expenses set deleted_at = now() where memo = 'アスクル 81279751/640896';
  insert into app.expenses (incurred_on, category, name, amount, card_id, memo) values (current_date, '変動費', 'CSVのプチプチ', 5960, v_card, 'アスクル 81279751/1');
  n := app.import_askul_shipment(t, '81279751', v_rows, null);
  if n <> 0 or exists (select 1 from app.expenses where name = 'CSVのプチプチ') then raise exception '消した経費が戻った'; end if;

  -- CSVから先に入っていた納品書番号（消したものも）は、メールからは入れない
  update app.expenses set deleted_at = now() where name = 'CSVの別便';
  perform app.record_askul_mail(t, 'gmail:ship2', 'shipment', '発送', now(), jsonb_build_object('order_key', 'TAAAAAAAAJXKOXUB', 'note_no', '81279752',
    'shipped_on', current_date - 1, 'lines', '[{"code":"640896","quantity":1}]'::jsonb));
  v_pending := app.pending_askul_shipments(t);
  if v_pending <> '[]' or (select state from app.askul_mail_shipments where note_no = '81279752') <> 'csv' then raise exception 'CSVから入った発送を見分けられない'; end if;

  -- 配送料は、分かれて発送されても注文に1回だけ。CSVに配送料があれば入れない
  perform app.record_askul_mail(t, 'gmail:order2', 'order', '注文', now(), replace(replace(v_order::text, 'JXKOXUB', 'JXKOXUC'), '"fee": 0', '"fee": 440')::jsonb);
  for n in 1..2 loop
    perform app.record_askul_mail(t, 'gmail:ship3' || n, 'shipment', '発送', now(), jsonb_build_object('order_key', 'TAAAAAAAAJXKOXUC', 'note_no', '9000000' || n,
      'shipped_on', current_date - 1, 'lines', '[{"code":"640896","quantity":1}]'::jsonb));
  end loop;
  v_rows := '[{"key":"640896","name":"プチプチ","amount":2980,"staff_id":null,"askul_item":"プチプチ","askul_quantity":1},{"key":"送料","name":"アスクル運賃","amount":440,"staff_id":null,"askul_item":null,"askul_quantity":null}]';
  if app.import_askul_shipment(t, '90000001', v_rows, null) <> 2 then raise exception '配送料が入らない'; end if;
  insert into app.expenses (incurred_on, category, name, amount, card_id, memo) values (current_date, '変動費', 'アスクル運賃', 440, v_card, 'アスクル 90000002/4');
  if app.import_askul_shipment(t, '90000002', v_rows, null) <> 1 then raise exception '2つ目の発送に配送料がまた入った'; end if;
  if (select count(*) from app.expenses where name = 'アスクル運賃' and amount = 440 and memo like 'アスクル 9000000%') <> 1 then raise exception '配送料が1回でない'; end if;

  -- 食い違いは経費にせず、1回だけ知らせる
  perform app.record_askul_mail(t, 'gmail:ship4', 'shipment', '発送', now(), jsonb_build_object('order_key', 'TAAAAAAAAJXKOXUC', 'note_no', '90000003',
    'shipped_on', current_date - 1, 'lines', '[{"code":"999999","quantity":1}]'::jsonb));
  n := app.import_askul_shipment(t, '90000003', null, '注文メールに無い商品があります（999999）');
  if n <> 0
    or (select state from app.askul_mail_shipments where note_no = '90000003') <> 'problem'
    or (select count(*) from app.sale_notices where source_key like '["askul-mail", "problem", "90000003"%') <> 1 then raise exception '食い違いを知らせない'; end if;
  perform app.record_askul_mail(t, 'gmail:bad', 'unreadable', '【アスクル】商品発送のお知らせ', now(), '{}');
  perform app.record_askul_mail(t, 'gmail:bad', 'unreadable', '【アスクル】商品発送のお知らせ', now(), '{}');
  if (select count(*) from app.sale_notices where source_key = '["askul-mail", "unreadable", "gmail:bad"]') <> 1 then raise exception '読めないメールを1回だけ知らせない'; end if;

  -- 見回り：動き始める前は「止まっています」と言わない。止まった・注文だけで発送が来ない・注文が見つからない、を1回ずつ知らせる
  n := app.check_askul_mail_health();
  if n <> 0 then raise exception '正常なのに知らせた: %', n; end if;
  perform app.askul_mail_seen(t, false);
  if exists (select 1 from app.askul_mail_status) then raise exception 'メール1通で「最後まで見た」ことになった'; end if;
  perform app.askul_mail_seen(t, true);
  update app.askul_mail_status set last_run_at = now() - interval '3 days';
  perform app.record_askul_mail(t, 'gmail:order5', 'order', '注文', now(), replace(v_order::text, 'JXKOXUB', 'JXKOXUD')::jsonb);
  update app.askul_mail_orders set received_at = now() - interval '11 days';
  perform app.record_askul_mail(t, 'gmail:ship5', 'shipment', '発送', now(), jsonb_build_object('order_key', 'TAAAAAAAAJXKOXUZ', 'note_no', '90000005',
    'shipped_on', current_date - 1, 'lines', '[{"code":"640896","quantity":1}]'::jsonb));
  update app.askul_mail_shipments set created_at = now() - interval '2 days';
  n := app.check_askul_mail_health();
  if n <> 3 then raise exception '見回りの知らせは3件のはず: %', n; end if;
  if app.check_askul_mail_health() <> 0 then raise exception '見回りが同じことを2回知らせた'; end if;
end $$;

-- 管理者のブラウザからのCSV取り込みと同じ書き方（RLSのもと、重なりは無視）でも、トリガーが権限で止まらない
select set_config('request.jwt.claim.sub',(select p.user_id from app.profiles p join app.staff s on s.id=p.staff_id where s.role='admin' and s.is_active limit 1)::text,true);
set local role authenticated;

do $$
begin
  if app.is_admin() then
    insert into app.expenses (id, incurred_on, category, name, amount, card_id, memo)
    select gen_random_uuid(), current_date, '変動費', '画面からのCSV', 1, id, memo
    from app.payment_cards, (values ('アスクル 81279751/7'), ('アスクル 70000001/1')) v(memo) where name = 'セゾンカード'
    on conflict (id) do nothing;
    if (select count(*) from app.expenses where name = '画面からのCSV') <> 1 then raise exception '画面からのCSVの重なりを止められない'; end if;
  else
    raise exception '管理者として試せていない';
  end if;
end $$;
rollback;
