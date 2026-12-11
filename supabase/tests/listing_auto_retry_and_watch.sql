-- 20261211070000_listing_auto_retry_and_watch.sql のテスト。最後に例外 ALL_PASSED を出して全部取り消す。
do $t$
declare
  ids uuid[]; ok_ids uuid[]; actor uuid; i app.items; op uuid[] := array[]::uuid[]; x uuid; r int; retry uuid;
  function_key text;
begin
  select id into actor from app.staff where is_active and role='admin' limit 1;
  select array_agg(id) into ok_ids from (select it.id from app.items it
    where it.sold_on is null and it.sales_channel in ('ヤフオク','メルカリ') and not coalesce(it.is_accessory,false)
      and app.listing_photos_approved(it.id)
      and not exists(select 1 from app.seller_operations p where p.item_id=it.id and p.status in ('queued','running','uncertain'))
    order by it.updated_at desc limit 2) s;
  select array_agg(id) into ids from (select it.id from app.items it
    where it.sold_on is null and it.sales_channel in ('ヤフオク','メルカリ') and not (it.id = any(ok_ids))
      and not exists(select 1 from app.seller_operations p where p.item_id=it.id and p.status in ('queued','running','uncertain'))
    order by it.updated_at desc limit 3) s;
  if coalesce(array_length(ok_ids,1),0)<2 or coalesce(array_length(ids,1),0)<3 then raise exception 'テスト用の商品が足りません'; end if;

  -- a: 押す前・一時的な読み取り失敗（通知しない→自動でやり直す）ok_ids[1]
  -- f: 同じ条件で25分前（予備の通知が出る）ok_ids[2]
  -- b: before_publish が無い失敗（通常どおり通知）ids[1]
  -- c: 条件は合うが商品が更新済み（やり直さず通知）ids[2]
  -- e: 順番待ち25分（見張りの通知）ids[3]
  foreach x in array array[ok_ids[1],ok_ids[2],ids[1],ids[2]] loop
    select * into i from app.items where id=x;
    insert into app.seller_operations(id,item_id,actor_id,kind,channel,account_id,expected_status,expected_updated_at,payload,status,claimed_at,created_at)
    values(gen_random_uuid(),i.id,actor,'listing',i.sales_channel,app.listing_account_for(i),i.status,
      case when x=ids[2] then i.updated_at-interval '1 second' else i.updated_at end,
      '{"title":"t"}'::jsonb,'running',clock_timestamp()-interval '30 minutes',clock_timestamp()-interval '30 minutes')
    returning id into function_key;
    op := op || function_key::uuid;
  end loop;
  update app.seller_operations set status='failed',finished_at=clock_timestamp()-interval '5 minutes',
    result=jsonb_build_object('note','ヤフオクの出品中一覧を確認できません','phase','choose_yahoo_end','before_publish',true) where id=op[1];
  update app.seller_operations set status='failed',finished_at=clock_timestamp()-interval '25 minutes',
    result=jsonb_build_object('note','ヤフオクの出品中一覧を確認できません','phase','choose_yahoo_end','before_publish',true) where id=op[2];
  update app.seller_operations set status='failed',finished_at=clock_timestamp()-interval '5 minutes',
    result=jsonb_build_object('note','ヤフオクの出品中一覧を確認できません','phase','choose_yahoo_end') where id=op[3];
  update app.seller_operations set status='failed',finished_at=clock_timestamp()-interval '5 minutes',
    result=jsonb_build_object('note','販売画面の読み込みが時間切れになりました','phase','listing_preflight','before_publish',true) where id=op[4];
  select * into i from app.items where id=ids[3];
  insert into app.seller_operations(id,item_id,actor_id,kind,channel,account_id,expected_status,expected_updated_at,payload,status,created_at)
  values(gen_random_uuid(),i.id,actor,'listing',i.sales_channel,app.listing_account_for(i),i.status,i.updated_at,'{}'::jsonb,'queued',clock_timestamp()-interval '25 minutes') returning id into x;
  op := op || x;

  if exists(select 1 from app.sale_notices where source_key=jsonb_build_array('operation-failed','seller_operations',op[1]::text)::text) then raise exception 'a: 自動でやり直す失敗に通知が出ました'; end if;
  if exists(select 1 from app.sale_notices where source_key=jsonb_build_array('operation-failed','seller_operations',op[2]::text)::text) then raise exception 'f: その場で通知が出ました'; end if;
  if not exists(select 1 from app.sale_notices where source_key=jsonb_build_array('operation-failed','seller_operations',op[3]::text)::text) then raise exception 'b: 通常の失敗に通知が出ません'; end if;

  -- 予備（10分ごとの別ジョブ）：20分以上たった f だけ通知
  perform app.auto_request_uncertain_listing_checks();
  if not exists(select 1 from app.sale_notices where source_key=jsonb_build_array('operation-failed','seller_operations',op[2]::text)::text and message like '%自動のやり直しが動いていません%') then raise exception 'f: 予備の通知が出ません'; end if;
  if exists(select 1 from app.sale_notices where source_key=jsonb_build_array('operation-failed','seller_operations',op[1]::text)::text) then raise exception 'a: 予備が早すぎます'; end if;
  if (select result->>'auto_retry_skipped' from app.seller_operations where id=op[2]) is distinct from '自動のやり直しが動いていません' then raise exception 'f: 予備の印がありません'; end if;

  r := app.auto_retry_listing_failures();
  select (result->>'auto_retry_id')::uuid into retry from app.seller_operations where id=op[1];
  if retry is null or not exists(select 1 from app.seller_operations where id=retry and status='queued' and item_id=ok_ids[1] and payload='{"title":"t"}'::jsonb) then raise exception 'a: やり直しが作られません'; end if;
  if exists(select 1 from app.sale_notices where source_key=jsonb_build_array('operation-failed','seller_operations',op[1]::text)::text) then raise exception 'a: やり直したのに通知が出ました'; end if;
  if (select result->>'auto_retry_skipped' from app.seller_operations where id=op[4]) is distinct from '商品が更新されています' then raise exception 'c: 更新済みを見分けません'; end if;
  if not exists(select 1 from app.sale_notices where source_key=jsonb_build_array('operation-failed','seller_operations',op[4]::text)::text and message like '%自動のやり直しはしていません：商品が更新されています%') then raise exception 'c: 通知が出ません'; end if;
  if (select result->>'auto_retry_id' from app.seller_operations where id=op[3]) is not null then raise exception 'b: 対象外をやり直しました'; end if;
  if not exists(select 1 from app.sale_notices where source_key=jsonb_build_array('operation-stuck-queued','seller_operations',op[5]::text)::text) then raise exception 'e: 順番待ちの見張りが通知しません'; end if;

  -- d: やり直しも同じ理由で失敗 → 2回目はやり直さず通知
  update app.seller_operations set status='running',claimed_at=clock_timestamp() where id=retry;
  update app.seller_operations set status='failed',finished_at=clock_timestamp()-interval '5 minutes',
    result=jsonb_build_object('note','ヤフオクの出品中一覧を確認できません','phase','choose_yahoo_end','before_publish',true) where id=retry;
  if not exists(select 1 from app.sale_notices where source_key=jsonb_build_array('operation-failed','seller_operations',retry::text)::text) then raise exception 'd: 2回目の失敗に通知が出ません'; end if;
  perform app.auto_retry_listing_failures();
  if (select result->>'auto_retry_id' from app.seller_operations where id=retry) is not null then raise exception 'd: 2回目もやり直しました'; end if;
  -- 2回呼んでも同じ通知は1件だけ
  perform app.auto_retry_listing_failures();
  if (select count(*) from app.sale_notices where source_key=jsonb_build_array('operation-stuck-queued','seller_operations',op[5]::text)::text)<>1 then raise exception 'e: 通知が重複しました'; end if;

  if r<>1 or (select result->>'auto_retry_id' from app.seller_operations where id=op[2]) is not null then raise exception 'f: 予備で通知した後にやり直しました (r=%)', r; end if;
  raise exception 'ALL_PASSED retried=%', r;
end
$t$;
