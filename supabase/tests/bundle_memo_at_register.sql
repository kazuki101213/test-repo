-- 2026-12-29：まとめて取引で買った商品は、追跡番号を待たずに、在庫に登録した時点で「…同梱。」のコメントが入る。
begin;
do $test$
declare aa uuid; n integer;
begin
 select id into aa from app.staff where code='AA';
 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=aa limit 1),true);

 -- 1. 組の控えが先：1つずつ登録しても、2つ目で入り、3つ目で全部の番号にそろう。
 set local role authenticated;
 perform app.record_purchase_bundle('ヤフオク','g900000001',array['g900000001','t900000001','l900000001']);
 reset role;
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,marketplace_item_id) values(980001,aa,current_date,'テスト機',1000,'ヤフオク','g900000001');
 if exists(select 1 from app.items where lot_seq=980001 and memo is not null) then raise exception '1: 1つだけで書いた'; end if;
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,marketplace_item_id,memo) values(980002,aa,current_date,'テスト機',1000,'ヤフオク','t900000001','着払いです。');
 if (select memo from app.items where lot_seq=980001) is distinct from '980001、980002同梱。'
   or (select memo from app.items where lot_seq=980002) is distinct from '着払いです。 / 980001、980002同梱。' then raise exception '1: 2つ目'; end if;
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,marketplace_item_id) values(980003,aa,current_date,'テスト機',1000,'ヤフオク','l900000001');
 if (select array_agg(memo order by lot_seq) from app.items where lot_seq between 980001 and 980003)
   is distinct from array['980001、980002、980003同梱。','着払いです。 / 980001、980002、980003同梱。','980001、980002、980003同梱。'] then
   raise exception '1: 3つ目 %',(select array_agg(memo order by lot_seq) from app.items where lot_seq between 980001 and 980003); end if;

 -- 2. 追跡番号が2つだけ先に入っても、3つそろっても、文言は増えない。
 update app.items set tracking_no='990000000011' where lot_seq in (980001,980002);
 perform app.add_bundle_memos();
 update app.items set tracking_no='9900-0000-0011' where lot_seq=980003;
 perform app.add_bundle_memos();
 if (select array_agg(memo order by lot_seq) from app.items where lot_seq between 980001 and 980003)
   is distinct from array['980001、980002、980003同梱。','着払いです。 / 980001、980002、980003同梱。','980001、980002、980003同梱。'] then raise exception '2: 追跡番号のあとに文言が増えた'; end if;

 -- 3. 3件を1度に登録（今回の2731〜2733と同じ形）。
 perform app.record_purchase_bundle('ヤフオク','g900000002',array['g900000002','t900000002','l900000002']);
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,marketplace_item_id)
  values(980011,aa,current_date,'テスト機',1000,'ヤフオク','g900000002'),(980012,aa,current_date,'テスト機',1000,'ヤフオク','t900000002'),(980013,aa,current_date,'テスト機',1000,'ヤフオク','l900000002');
 select count(*) into n from app.items where memo='980011、980012、980013同梱。'; if n<>3 then raise exception '3: %',n; end if;
 -- 同じ組をもう一度控えても変わらない
 if app.record_purchase_bundle('ヤフオク','g900000002',array['l900000002','t900000002','g900000002'])<>0 then raise exception '3: 二重に書いた'; end if;

 -- 4. 控えが登録より後に届いた。手で書いた文言・順番の違う文言があれば足さない。
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,marketplace_item_id,memo)
  values(980021,aa,current_date,'テスト機',1000,'ヤフオク','g900000003',null),(980022,aa,current_date,'テスト機',1000,'ヤフオク','1900000003','980022，980021同梱');
 perform app.record_purchase_bundle('ヤフオク','g900000003',array['g900000003','1900000003']);
 if (select array_agg(memo order by lot_seq) from app.items where lot_seq in (980021,980022)) is distinct from array['980021、980022同梱。','980022，980021同梱'] then raise exception '4'; end if;

 -- 5. 控えの無い商品・予備のリモコンを使った商品・ほかの仕入先には書かない。本体と同じ番号の付属品だけなら書かない。
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,marketplace_item_id) values(980031,aa,current_date,'テスト機',1000,'ヤフオク','x900000001');
 perform app.record_purchase_bundle('ヤフオク','g900000004',array['g900000004','t900000004']);
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,marketplace_item_id,memo)
  values(980032,aa,current_date,'テスト機',1000,'ヤフオク','g900000004',null),(980033,aa,current_date,'テスト機',1000,'ヤフオク','t900000004','利用記録：980032へ');
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,marketplace_item_id) values(980034,aa,current_date,'テスト機',1000,'メルカリ','t900000004');
 if exists(select 1 from app.items where lot_seq between 980031 and 980034 and memo ~ '同梱') then raise exception '5: 書いてはいけない商品に書いた'; end if;

 -- 6. 控えの無い組は、今までどおり追跡番号で書く。
 insert into app.items(lot_seq,purchaser_id,purchased_at,title,cost_amount,marketplace,marketplace_item_id,tracking_no,memo)
  values(980041,aa,current_date,'テスト機',1000,'メルカリ','m90000000041','990000000041',null),(980042,aa,current_date,'テスト機',1000,'メルカリ','m90000000042','990000000041','着払いです。');
 perform app.add_bundle_memos();
 if (select array_agg(memo order by lot_seq) from app.items where lot_seq in (980041,980042)) is distinct from array['980041、980042同梱。','着払いです。 / 980041、980042同梱。'] then raise exception '6'; end if;

 -- 7. 組が変わったら控えも入れ替わる。形の違う報告は受けない。
 perform app.record_purchase_bundle('ヤフオク','g900000005',array['g900000005','t900000005','l900000005']);
 perform app.record_purchase_bundle('ヤフオク','g900000005',array['g900000005','t900000005']);
 if (select count(*) from app.purchase_bundle_members where bundle_key='g900000005')<>2 then raise exception '7: 外れた商品が残った'; end if;
 for n in 1..5 loop
  begin
   case n when 1 then perform app.record_purchase_bundle('ヤフオク','g900000006',array['g900000006']);
    when 2 then perform app.record_purchase_bundle('ヤフオク','g900000006',array['t900000006','l900000006']);
    when 3 then perform app.record_purchase_bundle('メルカリ','g900000006',array['g900000006','t900000006']);
    when 4 then perform app.record_purchase_bundle('ヤフオク','g900000006',array['g900000006','こわれたID']);
    else perform app.record_purchase_bundle('ヤフオク','g900000006',array['g900000006',null]); end case;
   raise exception '7: 受けてはいけない報告を受けた %',n using errcode='XX000';
  exception when invalid_parameter_value then null; end;
 end loop;

 -- 8. 中の関数と表は画面から触れない。ログインしていなければ控えられない。
 set local role authenticated;
 begin perform app.write_bundle_memo(array[]::uuid[],array[1,2],true); raise exception '8: write'; exception when insufficient_privilege then null; end;
 begin perform 1 from app.purchase_bundle_members; raise exception '8: table'; exception when insufficient_privilege then null; end;
 perform set_config('request.jwt.claim.sub','',true);
 begin perform app.record_purchase_bundle('ヤフオク','g900000007',array['g900000007','t900000007']); raise exception '8: anon'; exception when insufficient_privilege then null; end;
 reset role;
end $test$;
rollback;
