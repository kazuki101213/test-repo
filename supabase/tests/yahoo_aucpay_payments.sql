-- 2026-12-30：かんたん決済の支払い明細の控えが残り、前からある支払い方法の控え・登録済みの金額は変わらないことを確かめる。
begin;
do $test$
declare aa uuid; amex uuid; paypay uuid; item uuid; v_cost integer; hint record; got jsonb;
 base jsonb := jsonb_build_object('account_label','ヤフオク1','bundled',false,'handled_at','2026-12-29 15:21+09','item_amount',6450,'shipping_amount',910,
  'coupon_amount',0,'fee_amount',0,'total_amount',7360,'status','受取連絡待ち');
begin
 select id into aa from app.staff where code='AA';
 insert into app.payment_cards(name) select n from unnest(array['PayPayカード','アメックスカード']) n
  where not exists(select 1 from app.payment_cards c where c.name=n);
 select id into amex from app.payment_cards where name='アメックスカード' and is_active limit 1;
 select id into paypay from app.payment_cards where name='PayPayカード' and is_active limit 1;
 insert into app.payment_card_numbers(last4,card_id) values('9911',amex) on conflict (last4) do update set card_id=excluded.card_id;

 -- 管理者でなければ使えない
 perform set_config('request.jwt.claim.sub','',true);
 begin perform app.yahoo_aucpay_known(array['26122900000001']); raise exception 'open to everyone'; exception when insufficient_privilege then null; end;
 begin perform app.yahoo_aucpay_record(base); raise exception 'open to everyone'; exception when insufficient_privilege then null; end;
 if has_function_privilege('anon','app.yahoo_aucpay_record(jsonb)','execute') then raise exception 'anon can record'; end if;
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=aa limit 1),true);
 set local role authenticated;

 -- 登録済み（6,450円・カード空）の商品：明細を読んでも金額は変わらず、空のカードだけ埋まる
 reset role;
 insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,purchased_at)
  values('ヤフオク','t930000001','https://auctions.yahoo.co.jp/jp/auction/t930000001','ヤフオク1','テスト機',current_date);
 insert into app.items(lot_seq,purchaser_id,deliverer_id,sales_channel,purchased_at,title,cost_amount,marketplace,marketplace_item_id,card_id,source_purchase_draft_id,created_at)
  values(993001,aa,aa,(select sales_channel from app.items where sales_channel is not null limit 1),current_date,'テスト機',6450,'ヤフオク','t930000001',null,(select id from app.marketplace_purchase_drafts where marketplace_item_id='t930000001'),'2027-01-05')
  returning id into item;
 set local role authenticated;
 if not app.yahoo_aucpay_record(base||jsonb_build_object('settle_id','26122900000001','marketplace','ヤフオク','item_id','t930000001','method','card',
   'card_brand','American Express','card_last4','9911','method_label','クレジットカード American Express 下4桁9911')) then raise exception 'observation not added'; end if;
 reset role;
 select cost_amount into v_cost from app.items where id=item;
 if v_cost<>6450 then raise exception 'registered amount changed: %',v_cost; end if;
 if (select card_id from app.items where id=item) is distinct from amex then raise exception 'blank card not filled'; end if;
 if (select total_amount from app.yahoo_aucpay_payments where settle_id='26122900000001')<>7360 then raise exception 'payment not kept'; end if;
 set local role authenticated;

 -- 前からある控え（購入手続きの画面で読んだもの）は変えない
 perform app.record_purchase_payment('ヤフオク','t930000002','other',null,'PayPayクレジット');
 if app.yahoo_aucpay_record(base||jsonb_build_object('settle_id','26122900000002','marketplace','ヤフオク','item_id','t930000002','method','card',
   'card_brand','American Express','card_last4','9911','method_label','クレジットカード American Express 下4桁9911')) then raise exception 'observation overwritten'; end if;
 select * into hint from app.purchase_payment_hint('ヤフオク','t930000002');
 if hint.label<>'PayPayクレジット' or hint.card_last4 is not null then raise exception 'old observation changed: %',hint; end if;

 -- Yahoo!フリマ・PayPayクレジット：カード以外の名前で控え、PayPayカードになる
 if not app.yahoo_aucpay_record(base||jsonb_build_object('settle_id','26122900000003','marketplace','ヤフフリ','item_id','z930000003','method','other','method_label','PayPayクレジット')) then raise exception 'flea'; end if;
 select * into hint from app.purchase_payment_hint('ヤフフリ','z930000003');
 if hint.card_id is distinct from paypay then raise exception 'flea hint: %',hint; end if;

 -- 同じ決済をもう一度読んでも1行のまま（状態だけ新しくなる）
 perform app.yahoo_aucpay_record(base||jsonb_build_object('settle_id','26122900000001','marketplace','ヤフオク','item_id','t930000001','method','card',
   'card_brand','American Express','card_last4','9911','method_label','クレジットカード American Express 下4桁9911','status','支払済み'));
 got := app.yahoo_aucpay_known(array['26122900000001','26122900000003','26122900000099']);
 if got<>'["26122900000001","26122900000003"]'::jsonb then raise exception 'known: %',got; end if;
 reset role;
 if (select count(*) from app.yahoo_aucpay_payments where settle_id='26122900000001')<>1
  or (select status from app.yahoo_aucpay_payments where settle_id='26122900000001')<>'支払済み' then raise exception 'second read'; end if;
 set local role authenticated;

 -- 未来の取扱日・カードなのに下4桁が無いものは入れない
 begin perform app.yahoo_aucpay_record(base||jsonb_build_object('settle_id','26122900000004','marketplace','ヤフオク','item_id','t930000004','method','other','method_label','PayPayクレジット','handled_at',(now()+interval '1 day')::text)); raise exception 'future'; exception when invalid_parameter_value then null; end;
 begin perform app.yahoo_aucpay_record(base||jsonb_build_object('settle_id','26122900000005','marketplace','ヤフオク','item_id','t930000005','method','card','method_label','クレジットカード')); raise exception 'card without last4'; exception when check_violation then null; end;
 reset role;
end $test$;
rollback;
