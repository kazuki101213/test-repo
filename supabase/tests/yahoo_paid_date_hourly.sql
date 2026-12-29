-- 2026-12-29：取引画面で確かめた支払い日が、空の購入日にだけ入ることを確かめる。
begin;
do $test$
declare aa uuid; today date := (now() at time zone 'Asia/Tokyo')::date; paid timestamptz := now() - interval '1 hour'; item uuid; item_sku text; v_draft app.marketplace_purchase_drafts%rowtype;
begin
 paid := greatest(paid, (today::timestamp at time zone 'Asia/Tokyo'));
 select id into aa from app.staff where code='AA';
 insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,purchased_at)
  select 'ヤフオク',v,'https://auctions.yahoo.co.jp/jp/auction/'||v,case when v='t910000005' then 'ヤフオク2' else 'ヤフオク1' end,'テスト機',today-2
  from unnest(array['t910000001','t910000002','t910000003','t910000004','t910000005','9100000006']) v;
 update app.marketplace_purchase_drafts set purchased_at=today-1 where marketplace_item_id='t910000002'; -- 手で入れた日付
 insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,purchased_at)
  values('ヤフフリ','z910000001','https://paypayfleamarket.yahoo.co.jp/item/z910000001','ヤフオク1','テスト機','2026-12-20');

 -- 管理者でなければ使えない
 perform set_config('request.jwt.claim.sub','',true);
 begin perform app.yahoo_payment_candidates(array['ヤフオク1']); raise exception 'open to everyone'; exception when insufficient_privilege then null; end;
 begin perform app.yahoo_payment_record('t910000001','paid',paid); raise exception 'open to everyone'; exception when insufficient_privilege then null; end;
 if has_function_privilege('anon','app.yahoo_payment_record(text,text,timestamptz)','execute') then raise exception 'anon can record'; end if;
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=aa limit 1),true);
 set local role authenticated;

 -- 空のヤフオクだけ、自分のアカウントの分だけを見る
 if app.yahoo_payment_candidates(array['ヤフオク1'])<>'["9100000006","t910000001","t910000003","t910000004"]'::jsonb then raise exception 'candidates: %',app.yahoo_payment_candidates(array['ヤフオク1']); end if;
 if app.yahoo_payment_candidates('{}')<>'[]'::jsonb then raise exception 'no account must read nothing'; end if;

 -- 未払い・読めない時は空のまま。確かめた商品は後ろに回る
 if app.yahoo_payment_record('9100000006','unpaid') or app.yahoo_payment_record('t910000003','unreadable') then raise exception 'date without payment'; end if;
 if app.yahoo_payment_candidates(array['ヤフオク1'])->>0<>'t910000001' then raise exception 'order'; end if;
 -- 支払い済みはその日（日本時間）になる
 if not app.yahoo_payment_record('t910000001','paid',paid) then raise exception 'paid date not used'; end if;
 -- 手で入れた日付は変えない。落札より前の日は入れない。ほかの仕入先は変えない
 if app.yahoo_payment_record('t910000002','paid',paid) or app.yahoo_payment_record('t910000004','paid',paid-interval '5 days') or app.yahoo_payment_record('z910000001','paid',paid) then raise exception 'overwrote a date'; end if;
 -- もう一度読んでも変わらない
 if app.yahoo_payment_record('t910000001','paid',paid-interval '1 day') then raise exception 'second read changed the date'; end if;
 begin perform app.yahoo_payment_record('t910000003','paid'); raise exception 'paid without a time'; exception when invalid_parameter_value then null; end;
 begin perform app.yahoo_payment_record('t910000003','paid',now()+interval '1 day'); raise exception 'future date'; exception when invalid_parameter_value then null; end;
 begin perform app.yahoo_payment_record('t910000003','unpaid',paid); raise exception 'unpaid with a time'; exception when invalid_parameter_value then null; end;
 reset role;
 if exists(select 1 from (values('t910000001',today),('t910000002',today-1),('t910000003',null),('t910000004',null),('t910000005',null),('9100000006',null),('z910000001','2026-12-20'::date)) e(id,day)
  join app.marketplace_purchase_drafts d on d.marketplace_item_id=e.id where d.purchased_at is distinct from e.day) then raise exception 'dates'; end if;

 -- 日本時間の日付で入れる（UTCでは前の日になる 0:30）
 update app.marketplace_purchase_drafts set won_on='2026-12-20',purchased_at=null where marketplace_item_id='t910000003';
 perform app.yahoo_payment_record('t910000003','paid','2026-12-23 00:30+09');
 if (select purchased_at from app.marketplace_purchase_drafts where marketplace_item_id='t910000003') is distinct from '2026-12-23' then raise exception 'JST day'; end if;

 -- 登録したあとに読んでも、購入日・SKU・仕入れリストは変わらない
 select * into v_draft from app.marketplace_purchase_drafts where marketplace_item_id='t910000004';
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,marketplace_item_id,source_purchase_draft_id)
  values(990104,aa,today-1,'テスト機',1000,'ヤフオク','t910000004',v_draft.id) returning id,sku into item,item_sku;
 if app.yahoo_payment_record('t910000004','paid',paid) or not exists(select 1 from app.items where id=item and purchased_at=today-1 and sku=item_sku)
  or (select purchased_at from app.marketplace_purchase_drafts where id=v_draft.id) is not null then raise exception 'registered item was changed'; end if;
end $test$;
rollback;
