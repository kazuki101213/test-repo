\set ON_ERROR_STOP on
-- 請求書の承認LINEに付ける「作業が止まっている品物」の文。CI用の使い捨てデータのみ。
begin;
insert into app.staff(id,code,name,role) values
 ('99770000-0000-0000-0000-000000000001','QS','stalled fixture','deliverer'),
 ('99770000-0000-0000-0000-000000000002','QT','stalled other','deliverer');
insert into app.products(id,asin,model_no) values
 ('99770000-0000-0000-0000-0000000000a1','B0STALL001','MODEL-A'),
 ('99770000-0000-0000-0000-0000000000a2','B0STALL002','MODEL-B');
create temporary table stalled_cases(sku text,staff text,status app.item_status,product uuid,created_days int,event_days int);
insert into stalled_cases values
 ('997001-AAQS-20261101-100','QS','検品中','99770000-0000-0000-0000-0000000000a1',40,10),  -- 10日
 ('997002-AAQS-20261101-100','QS','検品中','99770000-0000-0000-0000-0000000000a1',40,1),   -- 1日なので出さない
 ('997003-AAQS-20261101-100','QS','受取前',null,4,null),                                     -- 受取前は5日から
 ('997004-AAQS-20261101-100','QS','受取前',null,90,null),                                    -- 記録より前から：90日以上
 ('997005-AAQS-20261101-100','QS','商品登録前','99770000-0000-0000-0000-0000000000a2',40,5), -- 同じ通し番号の3点（SKUの末尾は原価で変わる）
 ('997005-AAQS-20261101-200','QS','商品登録前','99770000-0000-0000-0000-0000000000a1',40,5),
 ('997005-AAQS-20261101-300','QS','商品登録前',null,40,5),
 ('997006-AAQS-20261101-100','QS','動作不良','99770000-0000-0000-0000-0000000000a1',40,20),  -- 対象外の状態
 ('997007-AAQT-20261101-100','QT','検品中','99770000-0000-0000-0000-0000000000a1',40,20),   -- 別の担当者
 ('997008-AAQS-20261101-100','QS','Amazon返送依頼',null,40,3);                               -- 3日ちょうど
-- 同じ通し番号の2点目・3点目は、本番と同じく本体の付属品（SKUの頭が同じ）にする
insert into app.items(lot_seq,sku,purchaser_id,deliverer_id,title,cost_amount,marketplace,tracking_no)
select split_part(c.sku,'-',1)::int,c.sku,(select id from app.staff where code='AA'),(select id from app.staff where code=c.staff),
 c.sku,1000,'ヤフオク',case when c.status='受取前' then null else 'tracking' end
from stalled_cases c where split_part(c.sku,'-',4)='100';
insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,is_accessory,parent_item_id,tracking_no)
select split_part(c.sku,'-',1)::int,(select id from app.staff where code='AA'),(select id from app.staff where code=c.staff),
 current_date,c.sku,split_part(c.sku,'-',4)::int,'ヤフオク',true,
 (select b.id from app.items b where b.title=split_part(c.sku,'-',1)||'-AAQS-20261101-100'),'tracking'
from stalled_cases c where split_part(c.sku,'-',4)<>'100' order by c.sku;
do $$begin
  if (select count(distinct split_part(sku,'-',1)) from app.items where title like '997005-%')<>1 then
    raise exception 'Accessory fixture did not share the body serial: %',(select string_agg(sku,' ') from app.items where title like '997005-%');
  end if;
end $$;
-- 付属品の状態は本体に合わせて動くので、付属品→本体の順に1行ずつ直す
do $$
declare r record;
begin
  for r in select i.id,c.status,c.product,c.created_days from app.items i join stalled_cases c on c.sku=i.title
    order by i.is_accessory desc, c.sku loop
    update app.items set status=r.status,product_id=r.product where id=r.id;
  end loop;
  for r in select i.id,c.status from app.items i join stalled_cases c on c.sku=i.title
    where i.status<>c.status order by i.is_accessory, c.sku loop
    update app.items set status=r.status where id=r.id;
  end loop;
end $$;
update app.items i set created_at=now()-make_interval(days=>c.created_days)-interval '1 hour'
from stalled_cases c where i.title=c.sku;
insert into app.inventory_workflow_events(id,item_id,actor_id,action,from_status,to_status,created_at)
select gen_random_uuid(),i.id,i.deliverer_id,'fixture','受取前',c.status,now()-make_interval(days=>c.event_days)-interval '1 hour'
from stalled_cases c join app.items i on i.title=c.sku where c.event_days is not null;

do $$
declare got text; expected text;
begin
  if exists(select 1 from app.items i join stalled_cases c on c.sku=i.title where i.status<>c.status) then
    raise exception 'Fixture status changed by workflow validation: %',
      (select string_agg(i.title||'='||i.status||'/'||c.status,' ') from app.items i join stalled_cases c on c.sku=i.title where i.status<>c.status);
  end if;
  got:=app.stalled_items_text('99770000-0000-0000-0000-000000000001');
  expected:='お疲れさまです。'||E'\n'||'管理アプリで、作業が止まっている品物をまとめました。'||E'\n'||
    'お手数ですが、ご確認のうえ作業をお願いします。'||E'\n'||
    'すでに作業が終わっているものは、アプリの状態の更新をお願いします。'||E'\n\n'||
    '検品中（1件）'||E'\n'||'　MODEL-A、997001（10日）'||E'\n\n'||
    '商品登録前（1件）'||E'\n'||'　MODEL-A・MODEL-B、997005（5日）'||E'\n\n'||
    'Amazon返送依頼（1件）'||E'\n'||'　型番なし、997008（3日）'||E'\n\n'||
    '受取前（1件）'||E'\n'||'　型番なし、997004（90日以上）'||E'\n\n'||
    'よろしくお願いいたします。';
  if got is distinct from expected then raise exception 'Stalled text mismatch: %', got; end if;
  -- 止まっている品物が1件もない担当者にも、4区分とも0件の一覧を付ける。作業のお願いの2行は出さない
  if app.stalled_items_text('99770000-0000-0000-0000-000000000099') is distinct from
    'お疲れさまです。'||E'\n'||'管理アプリで、作業が止まっている品物をまとめました。'||E'\n\n'||
    '検品中（0件）'||E'\n\n'||'商品登録前（0件）'||E'\n\n'||'Amazon返送依頼（0件）'||E'\n\n'||'受取前（0件）'||E'\n\n'||
    'よろしくお願いいたします。' then
    raise exception 'Staff without stalled items should get an all-zero list: %',app.stalled_items_text('99770000-0000-0000-0000-000000000099');
  end if;
end $$;

-- 該当が無い区分も「（0件）」と出す
do $$
declare got text;
begin
  got:=app.stalled_items_text('99770000-0000-0000-0000-000000000002');
  if got is distinct from 'お疲れさまです。'||E'
'||'管理アプリで、作業が止まっている品物をまとめました。'||E'
'||
    'お手数ですが、ご確認のうえ作業をお願いします。'||E'
'||
    'すでに作業が終わっているものは、アプリの状態の更新をお願いします。'||E'

'||
    '検品中（1件）'||E'
'||'　MODEL-A、997007（20日）'||E'

'||
    '商品登録前（0件）'||E'

'||'Amazon返送依頼（0件）'||E'

'||'受取前（0件）'||E'

'||
    'よろしくお願いいたします。' then
    raise exception 'Zero sections not shown: %', got;
  end if;
end $$;

-- 30件を超える区分は「ほか n件」にまとめる
insert into app.items(lot_seq,sku,purchaser_id,deliverer_id,title,cost_amount,marketplace,tracking_no)
select 998000+n,(998000+n)::text||'-AAQT-20261101-100',(select id from app.staff where code='AA'),
 '99770000-0000-0000-0000-000000000002','stalled many',100,'ヤフオク','tracking' from generate_series(1,35) n;
update app.items set status='商品登録前',created_at=now()-interval '200 days' where title='stalled many';
do $$
declare got text;
begin
  got:=app.stalled_items_text('99770000-0000-0000-0000-000000000002');
  if got not like '%商品登録前（35件）%' or got not like '%　ほか5件%' or got not like '%検品中（1件）%' or got not like '%Amazon返送依頼（0件）%受取前（0件）%よろしく%' then
    raise exception 'Long list not shortened: %', got;
  end if;
  if char_length(got)>4800 then raise exception 'List too long for LINE'; end if;
end $$;

-- 型番が長く件数も多いときも、4,800字以内で締めの挨拶まで入り、収まらない分は「ほか」にする
insert into app.products(id,asin,model_no) values('99770000-0000-0000-0000-0000000000a3','B0STALL003',repeat('LONGMODEL-',12));
insert into app.items(lot_seq,sku,purchaser_id,deliverer_id,title,cost_amount,marketplace,tracking_no)
select 999000+n,(999000+n)::text||'-AAQT-20261101-100',(select id from app.staff where code='AA'),
 '99770000-0000-0000-0000-000000000002','stalled long',100,'ヤフオク','tracking' from generate_series(1,90) n;
update app.items set status=(array['検品中','Amazon返送依頼','商品登録前']::app.item_status[])[1+(lot_seq%3)],
 product_id='99770000-0000-0000-0000-0000000000a3',created_at=now()-interval '200 days' where title='stalled long';
do $$
declare got text;
begin
  got:=app.stalled_items_text('99770000-0000-0000-0000-000000000002');
  if char_length(got)>4800 or got not like '%よろしくお願いいたします。' or got not like '%　ほか%件%'
     or got not like '%　'||repeat('LONGMODEL-',12)||'、%' then
    raise exception 'Long list not kept within LINE size: % chars', char_length(got);
  end if;
end $$;

-- 権限：本体は誰からも直接呼べない。見本は管理者だけ。
do $$
begin
  if has_function_privilege('authenticated','app.stalled_items_text(uuid)','EXECUTE')
     or has_function_privilege('anon','app.invoice_stalled_items_preview(uuid)','EXECUTE')
     or not has_function_privilege('authenticated','app.invoice_stalled_items_preview(uuid)','EXECUTE') then
    raise exception 'Stalled list privileges wrong';
  end if;
end $$;
do $$
declare admin_user text; worker_user text;
begin
  select user_id::text into strict admin_user from app.profiles where staff_id=(select id from app.staff where code='AA') limit 1;
  select user_id::text into strict worker_user from app.profiles where staff_id=(select id from app.staff where code='DD') limit 1;
  perform set_config('request.jwt.claim.sub',admin_user,true);
  execute 'set local role authenticated';
  if app.invoice_stalled_items_preview('99770000-0000-0000-0000-000000000001') not like '%997001%' then
    raise exception 'Admin preview missing';
  end if;
  perform set_config('request.jwt.claim.sub',worker_user,true);
  if app.invoice_stalled_items_preview('99770000-0000-0000-0000-000000000001') is not null then
    raise exception 'Worker can read another staff list';
  end if;
  execute 'reset role';
end $$;
-- 2026-12-24 商品登録前でも、FBA納品で発送済み（出荷日あり）のものは出さない
update app.items set shipped_on=current_date where title like '997005-%';
do $$
declare got text;
begin
  got:=app.stalled_items_text('99770000-0000-0000-0000-000000000001');
  if got like '%997005%' or got not like '%商品登録前（0件）%' or got not like '%997001%' then
    raise exception 'Shipped FBA item still listed: %',got;
  end if;
end $$;
rollback;
