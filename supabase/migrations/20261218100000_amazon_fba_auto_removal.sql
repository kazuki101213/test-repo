-- 2026-12-18 ユーザー指示：「返品が来たら、確認なしで自動で返送依頼まで出してよい」「返送先は、ブルーレイは久保田真由さん、小物は久保田ゆかりさん（アプリで確認）」
-- 「できなかったら、やることで管理者に『返送依頼』、納品担当者に『返送依頼お願いします』を出す」。
--
-- 流れ：
--   1. 返品レポートの取り込み（import_amazon_fba_customer_returns）が a の行を新しく作ったら、返送依頼の待ち行列に入れる。
--      手で登録済みの行に結び付けただけのもの（linked）は入れない（もう誰かが返送依頼を出している可能性があるため）。
--   2. Edge関数 amazon-fba-removal-request が、Amazonの倉庫に戻った在庫（販売可・販売不可）を確かめてから、
--      フィード POST_FLAT_FILE_FBA_CREATE_REMOVAL で返送依頼を1件出す。送り先は a の行の納品担当者の住所（請求書の設定）。
--   3. Amazonの処理結果で成功を確かめたら、「発送依頼済」を押したのと同じ扱いにする（return_request_completed_at、状態は検品中）。
--      返送の追跡番号は、今までどおり amazon-fba-returns が返送出荷明細から記録する。
--   4. 出せなかったら state='manual' にして、管理者のやること「返送依頼」と納品担当者のやること「返送依頼お願いします。」に出す。
--      納品担当者が「発送依頼済」を押すか、管理者が「完了」を押すと消える。

-- 送り先の住所（請求書の設定から読む）。service_role だけが使う。
create or replace function app.amazon_removal_address(p_staff_id uuid)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
declare v_name text; v_addr text; v_postal text; v_phone text; a record;
begin
 select regexp_replace(coalesce(nullif(btrim(s.display_name),''), s.name), '^[A-Z]{2} +', '') into v_name
   from app.staff s where s.id = p_staff_id and s.is_active;
 if v_name is null then return null; end if;
 select p.details->>'address', p.details->>'postal', p.details->>'phone' into v_addr, v_postal, v_phone
   from app.delivery_invoice_profiles p where p.staff_id = p_staff_id;
 if nullif(btrim(v_addr),'') is null then return null; end if;
 select * into a from app.split_jp_address(v_addr);
 v_postal := regexp_replace(translate(coalesce(nullif(v_postal,''), substring(v_addr from '〒?([0-9０-９]{3}[-－ー]?[0-9０-９]{4})'),''),'０１２３４５６７８９','0123456789'),'[^0-9]','','g');
 v_phone := regexp_replace(translate(coalesce(v_phone,''),'０１２３４５６７８９','0123456789'),'[^0-9]','','g');
 if a.prefecture is null or a.city is null or nullif(a.address_line,'') is null
    or v_postal !~ '^[0-9]{7}$' or v_phone !~ '^[0-9]{10,11}$' then return null; end if;
 return jsonb_build_object('name', v_name, 'postal', substr(v_postal,1,3)||'-'||substr(v_postal,4),
   'prefecture', a.prefecture, 'city', a.city, 'line', a.address_line, 'phone', v_phone);
end $function$;
revoke all on function app.amazon_removal_address(uuid) from public, anon, authenticated;
grant execute on function app.amazon_removal_address(uuid) to service_role;

create table if not exists app.amazon_fba_removal_requests (
  item_id uuid primary key references app.items(id) on delete cascade,
  account_id text not null check (account_id in ('amazon-1','amazon-2')),
  source_sku text not null check (length(btrim(source_sku)) between 1 and 128),
  -- Amazonの出品者返送注文ID。最大10文字（Amazonの決まり。2026-12-18 実際のフィードで確認）。
  merchant_order_id text not null unique check (merchant_order_id ~ '^[A-Z0-9]{1,10}$'),
  state text not null default 'waiting' check (state in ('waiting','submitting','submitted','done','manual','cancelled')),
  quantity_kind text check (quantity_kind in ('sellable','unsellable')),
  feed_id text check (length(feed_id) <= 100),
  attempts integer not null default 0,
  last_error text check (length(last_error) <= 500),
  manual_reason text check (length(manual_reason) <= 500),
  next_try_at timestamptz not null default now(),
  submitted_at timestamptz,
  done_at timestamptz,
  lease_id uuid,
  lease_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table app.amazon_fba_removal_requests enable row level security;
revoke all on app.amazon_fba_removal_requests from anon, authenticated;
grant select, insert, update on app.amazon_fba_removal_requests to service_role;
create index if not exists amazon_fba_removal_requests_due on app.amazon_fba_removal_requests(next_try_at)
  where state in ('waiting','submitting','submitted');

-- 取り込みが a の行を新しく作ったところ（imported:=imported+1;）で、待ち行列にも入れる。
do $patch$
declare original text; patched text;
begin
  original := pg_get_functiondef('app.import_amazon_fba_customer_returns(text,uuid,text,jsonb)'::regprocedure);
  if position('app.amazon_fba_removal_requests' in original) > 0 then return; end if;
  patched := replace(original, 'imported:=imported+1;',
    'imported:=imported+1;
          insert into app.amazon_fba_removal_requests(item_id,account_id,source_sku,merchant_order_id)
          values(existing_id,p_account_id,shipment.source_sku,''R''||upper(substr(replace(existing_id::text,''-'',''''),1,9)))
          on conflict (item_id) do nothing;');
  if patched = original or (length(patched) - length(replace(patched, 'app.amazon_fba_removal_requests', ''))) <> length('app.amazon_fba_removal_requests') then
    raise exception 'import_amazon_fba_customer_returns の想定した箇所が見つかりません';
  end if;
  execute patched;
end $patch$;

-- Edge関数が処理する分を借りる（最大 p_limit 件）。もう返送依頼が要らない行（手で発送依頼済にした等）は待ちから外す。
create or replace function app.claim_amazon_fba_removal_requests(p_limit integer default 5)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare result jsonb;
begin
  update app.amazon_fba_removal_requests r set state='cancelled', updated_at=now(), lease_id=null, lease_until=null
  from app.items i
  where i.id=r.item_id and r.state='waiting'
    and (i.status<>'Amazon返送依頼' or i.return_request_completed_at is not null);

  with picked as (
    select r.item_id from app.amazon_fba_removal_requests r
    where r.state in ('waiting','submitting','submitted') and r.next_try_at<=now()
      and coalesce(r.lease_until,'-infinity')<=clock_timestamp()
    order by r.created_at, r.item_id
    limit greatest(1, least(coalesce(p_limit,5), 10))
    for update skip locked
  ), leased as (
    update app.amazon_fba_removal_requests r
    set lease_id=gen_random_uuid(), lease_until=clock_timestamp()+interval '5 minutes', updated_at=now()
    from picked where r.item_id=picked.item_id
    returning r.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'item_id', l.item_id, 'lease_id', l.lease_id, 'account_id', l.account_id, 'source_sku', l.source_sku,
    'merchant_order_id', l.merchant_order_id, 'state', l.state, 'quantity_kind', l.quantity_kind,
    'feed_id', l.feed_id, 'attempts', l.attempts, 'created_at', l.created_at, 'submitted_at', l.submitted_at,
    'address', app.amazon_removal_address(i.deliverer_id)) order by l.created_at), '[]'::jsonb)
  into result
  from leased l join app.items i on i.id=l.item_id;
  return result;
end $function$;
revoke all on function app.claim_amazon_fba_removal_requests(integer) from public, anon, authenticated;
grant execute on function app.claim_amazon_fba_removal_requests(integer) to service_role;

-- 状態を進める。借りた印（lease）が一致するときだけ書く。
create or replace function app.update_amazon_fba_removal_request(
  p_item_id uuid, p_lease_id uuid, p_action text,
  p_detail text default null, p_feed_id text default null, p_retry_minutes integer default null, p_quantity_kind text default null)
 returns boolean
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare r app.amazon_fba_removal_requests;
begin
  select * into r from app.amazon_fba_removal_requests
  where item_id=p_item_id and lease_id=p_lease_id and lease_until>clock_timestamp() for update;
  if not found then return false; end if;
  if p_action='submitting' then
    if p_quantity_kind not in ('sellable','unsellable') then raise exception '返送する在庫の種類が不正です'; end if;
    update app.amazon_fba_removal_requests set state='submitting', quantity_kind=p_quantity_kind,
      updated_at=now() where item_id=p_item_id;
    return true;  -- 送信中は借りたまま
  elsif p_action='submitted' then
    if coalesce(p_feed_id,'') !~ '^[A-Za-z0-9._-]{1,100}$' then raise exception 'フィードIDが不正です'; end if;
    update app.amazon_fba_removal_requests set state='submitted', feed_id=p_feed_id, submitted_at=now(),
      last_error=null, next_try_at=now()+interval '10 minutes' where item_id=p_item_id;
  elsif p_action='unsubmitted' then
    -- フィードを作れなかったことが確かなとき（Amazonがエラーを返した）。待ちに戻してやり直す。
    update app.amazon_fba_removal_requests set state='waiting', attempts=attempts+1, last_error=left(p_detail,500),
      next_try_at=now()+make_interval(mins=>greatest(coalesce(p_retry_minutes,60),5)) where item_id=p_item_id;
  elsif p_action='retry' then
    update app.amazon_fba_removal_requests set attempts=attempts+1, last_error=left(p_detail,500),
      next_try_at=now()+make_interval(mins=>greatest(coalesce(p_retry_minutes,60),5)) where item_id=p_item_id;
  elsif p_action='wait' then
    -- 倉庫での在庫の計上やAmazonの処理を待つだけ。失敗の回数には数えない。
    update app.amazon_fba_removal_requests set last_error=left(p_detail,500),
      next_try_at=now()+make_interval(mins=>greatest(coalesce(p_retry_minutes,60),5)) where item_id=p_item_id;
  elsif p_action='done' then
    update app.amazon_fba_removal_requests set state='done', done_at=now(), last_error=null where item_id=p_item_id;
    -- 「発送依頼済」を押したのと同じ扱い（app.apply_workflow_action の return_request_complete と同じ書き方）。
    update app.items set return_request_completed_at=clock_timestamp(), status='検品中'
    where id=p_item_id and status='Amazon返送依頼' and return_request_completed_at is null;
  elsif p_action='manual' then
    update app.amazon_fba_removal_requests set state='manual', manual_reason=left(coalesce(nullif(btrim(p_detail),''),'返送依頼を自動で出せませんでした'),500)
    where item_id=p_item_id;
  else
    raise exception '不明な操作です';
  end if;
  update app.amazon_fba_removal_requests set lease_id=null, lease_until=null, updated_at=now() where item_id=p_item_id;
  return true;
end $function$;
revoke all on function app.update_amazon_fba_removal_request(uuid,uuid,text,text,text,integer,text) from public, anon, authenticated;
grant execute on function app.update_amazon_fba_removal_request(uuid,uuid,text,text,text,integer,text) to service_role;

-- 管理者のやること「返送依頼」。
create or replace function app.admin_amazon_removal_tasks()
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
begin
  if not app.is_admin() then raise exception '管理者のみ確認できます' using errcode='42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'item_id', i.id, 'sku', i.sku, 'lot_seq', i.lot_seq, 'source_sku', r.source_sku,
      'account_label', case r.account_id when 'amazon-1' then 'Amazon1' else 'Amazon2' end,
      'model_no', p.model_no, 'title', i.title, 'reason', r.manual_reason, 'created_at', r.created_at,
      'deliverer_name', regexp_replace(coalesce(nullif(btrim(s.display_name),''), s.name), '^[A-Z]{2} +', ''))
      order by r.created_at, i.id)
    from app.amazon_fba_removal_requests r
    join app.items i on i.id=r.item_id
    left join app.products p on p.id=i.product_id
    left join app.staff s on s.id=i.deliverer_id
    where r.state='manual' and i.status='Amazon返送依頼' and i.return_request_completed_at is null), '[]'::jsonb);
end $function$;
revoke all on function app.admin_amazon_removal_tasks() from public, anon;
grant execute on function app.admin_amazon_removal_tasks() to authenticated;

-- 管理者が「完了」（セラーセントラルで返送依頼を出した）。発送依頼済と同じ扱いにする。
create or replace function app.complete_amazon_removal_task(p_item_id uuid)
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if not app.is_admin() then raise exception '管理者のみ操作できます' using errcode='42501'; end if;
  update app.amazon_fba_removal_requests set state='done', done_at=now(), updated_at=now()
  where item_id=p_item_id and state='manual';
  if not found then raise exception 'この返送依頼は対応済みか、見つかりません' using errcode='P0002'; end if;
  update app.items set return_request_completed_at=clock_timestamp(), status='検品中'
  where id=p_item_id and status='Amazon返送依頼' and return_request_completed_at is null;
end $function$;
revoke all on function app.complete_amazon_removal_task(uuid) from public, anon;
grant execute on function app.complete_amazon_removal_task(uuid) to authenticated;

-- 納品担当者のやること「返送依頼お願いします。」（kind = removal_request）。v_delivery_notice_tasks に1つ足す。
do $patch$
declare original text; patched text; branch text;
begin
  original := pg_get_viewdef('app.v_delivery_notice_tasks'::regclass);
  if position('removal_request' in original) > 0 then return; end if;
  branch := '
        UNION ALL
         SELECT (''removal:''::text || (i.id)::text),
            i.id,
            ''removal_request''::text AS text,
            r.updated_at,
            i.sku,
            i.lot_seq,
            i.marketplace_item_id,
            i.marketplace,
            i.marketplace_url,
            r.manual_reason
           FROM (app.amazon_fba_removal_requests r
             JOIN app.items i ON ((i.id = r.item_id)))
          WHERE ((r.state = ''manual''::text) AND (i.status = ''Amazon返送依頼''::app.item_status) AND (i.return_request_completed_at IS NULL))
        ), latest AS (';
  patched := replace(original, '
        ), latest AS (', branch);
  if patched = original then raise exception 'v_delivery_notice_tasks の想定した箇所が見つかりません'; end if;
  execute 'create or replace view app.v_delivery_notice_tasks with (security_invoker=true) as ' || patched;
end $patch$;
-- 納品担当者は自分の行（items の行の権限）だけが見える。表そのものは security_invoker のビューから読むので読み取りを許す。
grant select on app.amazon_fba_removal_requests to authenticated;
drop policy if exists amazon_fba_removal_requests_read on app.amazon_fba_removal_requests;
create policy amazon_fba_removal_requests_read on app.amazon_fba_removal_requests
  for select to authenticated using (exists (select 1 from app.items i where i.id = item_id));

-- 20分おき。処理する分があるときだけ呼ぶ。
select cron.schedule('amazon-fba-removal-request', '*/20 * * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'delivery_push_project_url') || '/functions/v1/amazon-fba-removal-request',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-amazon-cron-token', (select decrypted_secret from vault.decrypted_secrets where name = 'amazon_daily_sync_token')),
    body := '{}'::jsonb, timeout_milliseconds := 120000)
  where exists (select 1 from app.amazon_fba_removal_requests
    where state in ('waiting','submitting','submitted') and next_try_at <= now());
$job$);
