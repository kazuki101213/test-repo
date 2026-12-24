-- 2026-12-24 ユーザー指示：メルカリ1（ふわふわさん、mercari-1）はアカウント停止。もう見に行かない。
-- 拡張機能（フリマ取引サポート0.1.476）では外したが、サーバー側に「7アカウントそろうまで待つ」作りと、
-- メルカリ1あての通知・連絡を受け付ける作りが残っていた。
--  ・販売確認の開始待ち（extension_seller_daily_barrier）が7アカウントを待つため、12/25以降の販売確認が始まらなくなる
--  ・購入履歴の同期ボタン（purchase_sync）が7アカウントの登録を求めてエラーになる
--  ・メルカリ1の「販売確認が止まっています」通知、受取連絡・返送連絡・仕入先連絡がメルカリ1あてに作られる（開けないので進まない）
-- 停止したアカウントは app.is_retired_marketplace_account() で一か所にまとめる。

create or replace function app.is_retired_marketplace_account(p_account_id text)
returns boolean language sql immutable set search_path = ''
as $$ select coalesce(p_account_id in ('mercari-1'), false) $$;
grant execute on function app.is_retired_marketplace_account(text) to authenticated;

-- 通知：停止したアカウントの報告は通知しない（false を返す）
create or replace function app.extension_report_sales_check_problem(p_account_id text, p_reason text)
returns boolean
language plpgsql security definer set search_path = ''
as $function$
declare
  label text;
  reason text := left(btrim(regexp_replace(coalesce(p_reason, ''), '[[:cntrl:]]+', ' ', 'g')), 120);
begin
  if auth.uid() is null or not app.is_admin() then
    raise exception '管理者認証が必要です' using errcode = '42501';
  end if;
  if app.is_retired_marketplace_account(p_account_id) then return false; end if;
  label := case p_account_id
    when 'mercari-1' then 'メルカリ1' when 'mercari-2' then 'メルカリ2'
    when 'auctions-1' then 'ヤフオク1' when 'auctions-2' then 'ヤフオク2'
  end;
  if label is null or reason = '' then
    raise exception '販売確認の報告内容が不正です' using errcode = '22023';
  end if;
  return app.record_sale_notice(
    jsonb_build_array('sales-check-problem', p_account_id,
      ((now() at time zone 'Asia/Tokyo')::date)::text, md5(reason))::text,
    null,
    label || 'の販売確認が止まっています。売れた商品が取引中・LINE発送依頼に進みません｜' || reason);
end
$function$;

-- 販売確認の開始待ち：停止したアカウントを除いた全アカウントがそろえば始める
create or replace function app.extension_seller_daily_barrier(p_day date, p_profile_id uuid, p_account_ids text[])
 returns boolean
 language plpgsql
 security definer
 set search_path to 'pg_catalog', 'app'
as $function$
declare required text[];
begin
 if auth.uid() is null or not app.is_admin() or not exists(select 1 from app.staff where id=app.current_staff_id() and is_active) then raise exception '権限がありません' using errcode='42501';end if;
 if p_day is distinct from (clock_timestamp() at time zone 'Asia/Tokyo')::date or p_profile_id is null or cardinality(p_account_ids) not between 1 and 7 or exists(select 1 from unnest(p_account_ids) a where a is null or a not in ('mercari-1','mercari-2','auctions-1','auctions-2','flea-1','flea-2','rakuma-1')) then raise exception '完了情報を確認してください';end if;
 insert into app.seller_daily_barriers(day,profile_id,account_ids) values(p_day,p_profile_id,p_account_ids) on conflict(day,profile_id) do update set account_ids=excluded.account_ids;
 delete from app.seller_daily_barriers where day<p_day-14;
 select array_agg(a) into required from unnest(array['mercari-1','mercari-2','auctions-1','auctions-2','flea-1','flea-2','rakuma-1']) a where not app.is_retired_marketplace_account(a);
 return required <@ coalesce((select array_agg(distinct a) from app.seller_daily_barriers b cross join lateral unnest(b.account_ids) a where b.day=p_day), '{}'::text[]);
end $function$;

-- 購入履歴の同期ボタン：停止したアカウントを除いた全アカウントの登録があれば始める
create or replace function app.purchase_sync(p_action text, p_request_id uuid default null::uuid, p_profile_id uuid default null::uuid, p_claim_token uuid default null::uuid, p_result jsonb default null::jsonb)
 returns jsonb
 language plpgsql
 set search_path to 'pg_catalog', 'app'
as $function$
declare target uuid; claimed app.purchase_sync_requests; expected text[]:=array['mercari-1','mercari-2','auctions-1','auctions-2','flea-1','flea-2','rakuma-1']; active text[]; ids text[]; total integer;
begin
 if auth.uid() is null or not app.is_admin() or not exists(select 1 from app.staff where id=app.current_staff_id() and is_active) then raise exception '管理者としてログインしてください' using errcode='42501';end if;
 select array_agg(a order by a) into active from unnest(expected) a where not app.is_retired_marketplace_account(a);
 if p_action='request' then
  if p_request_id is null then raise exception '同期依頼IDが必要です';end if;
  perform pg_advisory_xact_lock(hashtextextended('purchase-sync:'||auth.uid()::text,0));
  select request_id into target from app.purchase_sync_requests where owner_id=auth.uid() and (request_id=p_request_id or (status in ('queued','running') and expires_at>now())) order by created_at desc limit 1;
  if target is null then
   select array_agg(distinct a order by a),count(*) into ids,total from app.marketplace_extension_runtime_status r cross join lateral jsonb_array_elements_text(r.accounts) a
    where r.mode<>'diagnostic' and r.reported_at>now()-interval '7 days' and r.accounts<@to_jsonb(active);
   if total<>cardinality(active) or cardinality(ids)<>cardinality(active) or not ids@>active then raise exception '%アカウントの拡張機能登録を確認できません。別PCのChromeを開いてください', cardinality(active);end if;
   insert into app.purchase_sync_requests(request_id,profile_id,owner_id,accounts)
    select p_request_id,r.profile_id,auth.uid(),r.accounts from app.marketplace_extension_runtime_status r
    where r.mode<>'diagnostic' and r.reported_at>now()-interval '7 days' and r.accounts<@to_jsonb(active) and jsonb_array_length(r.accounts)>0;
   target:=p_request_id;
  end if;
 elsif p_action='claim' then
  if p_profile_id is null then raise exception '実行プロファイルが必要です';end if;
  select * into claimed from app.purchase_sync_requests where owner_id=auth.uid() and profile_id=p_profile_id and status='queued' and expires_at>now() order by created_at limit 1 for update skip locked;
  if not found then return null;end if;
  update app.purchase_sync_requests set status='running',claim_token=gen_random_uuid(),expires_at=now()+interval '2 hours' where request_id=claimed.request_id and profile_id=p_profile_id returning * into claimed;
  return jsonb_build_object('requestId',claimed.request_id,'profileId',claimed.profile_id,'accounts',claimed.accounts,'token',claimed.claim_token,'expiresAt',claimed.expires_at);
 elsif p_action='finish' then
  if p_request_id is null or p_profile_id is null or p_claim_token is null or jsonb_typeof(p_result)<>'object' or p_result is null then raise exception '完了記録を確認してください';end if;
  if coalesce(p_result->>'imported','0') !~ '^[0-9]{1,7}$' or coalesce(p_result->>'errors','0') !~ '^[0-9]{1,7}$' then raise exception '件数が不正です';end if;
  update app.purchase_sync_requests set status=case when coalesce((p_result->>'errors')::integer,0)>0 then 'failed' else 'completed' end,
   result=jsonb_build_object('imported',coalesce((p_result->>'imported')::integer,0),'errors',coalesce((p_result->>'errors')::integer,0),'note',left(coalesce(p_result->>'note',''),500)),finished_at=now()
   where owner_id=auth.uid() and request_id=p_request_id and profile_id=p_profile_id and claim_token=p_claim_token and status='running';
  if not found and not exists(select 1 from app.purchase_sync_requests where owner_id=auth.uid() and request_id=p_request_id and profile_id=p_profile_id and claim_token=p_claim_token and status in ('completed','failed')) then raise exception '同期の予約が一致しません';end if;
  target:=p_request_id;
 elsif p_action='status' then
  target:=p_request_id;
  if target is null then select request_id into target from app.purchase_sync_requests where owner_id=auth.uid() order by created_at desc limit 1;end if;
 else raise exception '同期操作が不正です';end if;
 return jsonb_build_object('requestId',target,'profiles',coalesce((select jsonb_agg(jsonb_build_object('profileId',profile_id,'accounts',accounts,'status',case when status in ('queued','running') and expires_at<=now() then 'expired' else status end,'result',result,'createdAt',created_at,'expiresAt',expires_at,'finishedAt',finished_at) order by profile_id) from app.purchase_sync_requests where owner_id=auth.uid() and request_id=target),'[]'::jsonb));
end $function$;

-- 仕入先への連絡：停止したアカウントあてには作らない（開けないので進まず、ほかの連絡も止まる）
create or replace function app.queue_supplier_operation(p_item_id uuid, p_kind text, p_body text, p_account_id text, p_request_id uuid)
 returns uuid
 language plpgsql
 security definer
 set search_path to 'pg_catalog', 'app'
as $function$
declare i app.items;q app.supplier_operations;a uuid:=app.current_staff_id();expected text;begin
 select * into i from app.items where id=p_item_id for update;
 if auth.uid() is null or a is null or not exists(select 1 from app.staff where id=a and is_active) or not coalesce(app.is_admin() or i.deliverer_id=a or (app.current_role()='purchaser' and i.purchaser_id=a),false) then raise exception '権限がありません' using errcode='42501';end if;
 if i.status<>'動作不良' or i.supplier_contact_requested_at is null or i.sold_on is not null then raise exception '仕入先確認が必要な動作不良商品から操作してください';end if;
 if app.is_retired_marketplace_account(p_account_id) then raise exception '%は停止したアカウントのため、アプリからは連絡できません', app.marketplace_account_label(p_account_id);end if;
 expected:=case when p_account_id in ('mercari-1','mercari-2') then 'メルカリ' when p_account_id in ('auctions-1','auctions-2') then 'ヤフオク' when p_account_id in ('flea-1','flea-2') then 'ヤフフリ' when p_account_id='rakuma-1' then 'ラクマ' end;
 if expected is null or not (i.marketplace::text=expected or (expected='ヤフフリ' and i.marketplace::text='PayPayフリマ')) or nullif(i.marketplace_item_id,'') is null then raise exception '購入したアカウントを選択してください';end if;
 if coalesce(app.imported_purchase_account(i.marketplace::text,i.marketplace_item_id,i.source_purchase_draft_id),app.marketplace_account_label(i.purchase_account_id))
    <> app.marketplace_account_label(p_account_id) then
   raise exception '記録されている購入アカウントを選択してください';
 end if;
 select * into q from app.supplier_operations where id=p_request_id;
 if found then if q.item_id=i.id and q.actor_id=a and q.kind=p_kind and q.body is not distinct from p_body and q.account_id=p_account_id then return q.id;end if;raise exception '操作IDが重複しています';end if;
 if p_kind not in ('read','send') or p_request_id is null or (p_kind='send' and length(btrim(coalesce(p_body,''))) not between 1 and 2000) then raise exception '入力を確認してください';end if;
 if exists(select 1 from app.supplier_operations where item_id=i.id and status in ('queued','running','uncertain') and purpose is distinct from 'receipt') then raise exception '前の操作の結果を確認するまで再送できません';end if;
 insert into app.supplier_operations(id,item_id,actor_id,account_id,marketplace,external_id,contact_requested_at,kind,body) values(p_request_id,i.id,a,p_account_id,i.marketplace::text,i.marketplace_item_id,i.supplier_contact_requested_at,p_kind,p_body);return p_request_id;
end $function$;

-- 受取の連絡：停止したアカウントで買った取引には送らない（受取そのものは止めない）
create or replace function app.queue_supplier_receipt_message(p_item_id uuid)
 returns integer
 language plpgsql
 security definer
 set search_path to 'pg_catalog', 'app'
as $function$
declare
  r record; account_label text; destination text; queued integer:=0;
  body text:='この度はお取引いただき、ありがとうございます。'||chr(10)||
    '商品を受け取りました。'||chr(10)||
    '仕事の都合で外出が多く、受取評価が少し遅れてしまうかもしれません。'||chr(10)||
    'ご迷惑をおかけして申し訳ございませんが、よろしくお願いいたします。';
begin
  for r in
    select distinct on (i.marketplace, i.marketplace_item_id) i.*
    from app.items i
    where (i.id=p_item_id or (i.parent_item_id=p_item_id and i.is_accessory
             and not app.is_standalone_accessory_serial(i.sku,i.lot_seq)))
      and i.marketplace in ('ヤフオク','メルカリ','ヤフフリ','ラクマ') and nullif(btrim(i.marketplace_item_id),'') is not null
      and i.sold_on is null and i.returned_on is null
    order by i.marketplace, i.marketplace_item_id, (i.id=p_item_id) desc, i.created_at
  loop
    account_label:=coalesce(app.imported_purchase_account(r.marketplace::text,r.marketplace_item_id,r.source_purchase_draft_id),
      app.marketplace_account_label(r.purchase_account_id));
    destination:=case account_label when 'ヤフオク1' then 'auctions-1' when 'ヤフオク2' then 'auctions-2'
      when 'メルカリ1' then 'mercari-1' when 'メルカリ2' then 'mercari-2'
      when 'Yahoo!フリマ1' then 'flea-1' when 'Yahoo!フリマ2' then 'flea-2' when 'ラクマ1' then 'rakuma-1' end;
    -- 購入アカウントが分からない取引には送らない（受取は止めない）
    continue when destination is null or app.marketplace_account_family(destination) is distinct from r.marketplace::text;
    continue when app.is_retired_marketplace_account(destination);
    continue when exists(select 1 from app.supplier_operations q where q.purpose='receipt'
      and q.marketplace=r.marketplace::text and q.external_id=r.marketplace_item_id and q.status<>'failed');
    insert into app.supplier_operations(id,item_id,actor_id,account_id,marketplace,external_id,contact_requested_at,kind,body,purpose)
    values(gen_random_uuid(),r.id,app.current_staff_id(),destination,r.marketplace::text,r.marketplace_item_id,clock_timestamp(),'send',body,'receipt')
    on conflict (marketplace, external_id) where purpose='receipt' and status<>'failed' do nothing;
    if found then queued:=queued+1; end if;
  end loop;
  return queued;
end $function$;

-- 返送の連絡：停止したアカウントで買った取引は、追跡番号の記録だけして連絡は作らない
create or replace function app.queue_supplier_return_message(p_item app.items, p_tracking_no text, p_request_id uuid)
 returns void
 language plpgsql
 set search_path to 'pg_catalog', 'app'
as $function$
declare
  account_label text;
  destination_account text;
  message_body text:='商品を返送しました。'||chr(10)||'追跡番号：'||p_tracking_no||chr(10)||'よろしくお願いいたします。';
begin
  if p_item.marketplace not in ('ヤフオク','メルカリ') then return; end if;
  account_label:=coalesce(app.imported_purchase_account(p_item.marketplace::text,
    p_item.marketplace_item_id,p_item.source_purchase_draft_id),app.marketplace_account_label(p_item.purchase_account_id));
  destination_account:=case account_label when 'ヤフオク1' then 'auctions-1' when 'ヤフオク2' then 'auctions-2'
    when 'メルカリ1' then 'mercari-1' when 'メルカリ2' then 'mercari-2' end;
  if app.is_retired_marketplace_account(destination_account) then return; end if;
  if nullif(btrim(p_item.marketplace_item_id),'') is null
    or app.marketplace_account_family(destination_account) is distinct from p_item.marketplace::text then
    raise exception '仕入れ時の購入アカウントと商品IDを確認してください。追跡番号の送信先を特定できません。'
      using errcode='22023';
  end if;

  -- A message already confirmed on the site survives an app-only cancellation.
  if exists(select 1 from app.supplier_operations q where q.item_id=p_item.id and q.status='succeeded'
    and q.return_tracking_no=p_tracking_no and q.account_id=destination_account
    and q.marketplace=p_item.marketplace::text and q.external_id=p_item.marketplace_item_id) then return; end if;

  update app.supplier_operations q set status='failed',finished_at=clock_timestamp(),
    note='返品の追跡番号の送信を優先したため、取得を取り消しました'
  where q.item_id=p_item.id and q.kind='read' and q.status='queued';

  perform app.queue_supplier_operation(p_item.id,'send',message_body,destination_account,p_request_id);
  update app.supplier_operations set return_tracking_no=p_tracking_no where id=p_request_id;
end $function$;

notify pgrst, 'reload schema';
