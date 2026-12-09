-- 2026-12-09 仕入れ先へのメッセージ送信で「送信結果を確認できません」（uncertain）になったものを、
-- 人の手でなく、拡張機能が読み取りだけで後から確かめ直す（送り直しはしない）。Codex と話し合って決めた。
-- ・確かめるのは送信から7日まで、30分おき。見つからなくても failed にせず uncertain のまま。
-- ・7日たったら確かめるのをやめ、note に書いて1回だけ通知する。
-- ・uncertain の通知文に「再送しません。あとで自動で確かめます」を足す。後から確認できたときは通知しない。

alter table app.supplier_operations
  add column if not exists reconcile_checked_at timestamptz,
  add column if not exists reconcile_expired_at timestamptz;

create or replace function app.extension_supplier_uncertain(p_account_ids text[])
returns jsonb
language plpgsql
stable
security definer
set search_path to 'pg_catalog', 'app'
as $function$
begin
  if auth.uid() is null or not app.is_admin() or not exists(
    select 1 from app.staff where id=app.current_staff_id() and is_active
  ) then raise exception '権限がありません' using errcode='42501'; end if;
  return coalesce((select jsonb_agg(to_jsonb(q)) from (
    select o.* from app.supplier_operations o
    where o.status='uncertain' and o.kind='send' and o.account_id=any(p_account_ids)
      and o.reconcile_expired_at is null
      and (o.reconcile_checked_at is null or o.reconcile_checked_at < clock_timestamp() - interval '30 minutes')
    order by o.reconcile_checked_at nulls first, o.finished_at
    limit 1
  ) q),'[]'::jsonb);
end $function$;

create or replace function app.extension_reconcile_supplier_operation(p_id uuid, p_found boolean, p_messages jsonb)
returns text
language plpgsql
security definer
set search_path to 'pg_catalog', 'app'
as $function$
declare
  q app.supplier_operations;
  item_no text;
begin
  if auth.uid() is null or not app.is_admin() or not exists(
    select 1 from app.staff where id=app.current_staff_id() and is_active
  ) then raise exception '権限がありません' using errcode='42501'; end if;
  select * into q from app.supplier_operations where id=p_id for update;
  if q.id is null or q.status<>'uncertain' or q.kind<>'send' or q.reconcile_expired_at is not null then return 'skipped'; end if;
  if p_found is null then raise exception '結果を確認してください'; end if;
  if jsonb_typeof(p_messages) is distinct from 'array' or jsonb_array_length(p_messages)>500 or octet_length(p_messages::text)>2000000 then
    raise exception '会話の量を確認してください';
  end if;
  insert into app.marketplace_messages(marketplace,marketplace_item_id,item_id,external_id,author,author_role,body,sent_at)
  select q.marketplace,q.external_id,q.item_id,left(m->>'external_id',200),left(m->>'author',200),
    case when m->>'author_role' in ('self','other') then m->>'author_role' else 'unknown' end,
    left(m->>'body',10000),nullif(m->>'sent_at','')::timestamptz
  from jsonb_array_elements(p_messages) m
  where nullif(m->>'external_id','') is not null and nullif(m->>'body','') is not null
  on conflict(marketplace,marketplace_item_id,external_id) do update
    set body=excluded.body,author=excluded.author,author_role=excluded.author_role,sent_at=excluded.sent_at,synced_at=clock_timestamp();

  if p_found then
    -- succeeded への変更は通知の対象外（通知は failed / uncertain だけ）。
    update app.supplier_operations
      set status='succeeded', reconcile_checked_at=clock_timestamp(),
          note=left('後から送信を確認しました（送信直後は確認できず）',500)
      where id=q.id;
    return 'succeeded';
  end if;

  if coalesce(q.finished_at,q.created_at) < clock_timestamp() - interval '7 days' then
    update app.supplier_operations
      set reconcile_checked_at=clock_timestamp(), reconcile_expired_at=clock_timestamp(),
          note=left(coalesce(note,'')||'（7日確認できず。取引画面で確かめてください）',500)
      where id=q.id;
    select nullif(split_part(i.sku,'-',1),'') into item_no from app.items i where i.id=q.item_id;
    begin
      perform app.record_sale_notice(
        jsonb_build_array('operation-uncertain-expired','supplier_operations',q.id::text)::text,
        q.item_id,
        left(coalesce('【'||item_no||'】','')||'仕入れ先へのメッセージ送信を7日確かめても確認できません。取引画面で確かめてください（再送はしていません）',250));
    exception when others then
      raise warning 'reconcile expiry notice skipped: %', sqlerrm;
    end;
    return 'expired';
  end if;

  update app.supplier_operations set reconcile_checked_at=clock_timestamp() where id=q.id;
  return 'pending';
end $function$;

revoke all on function app.extension_supplier_uncertain(text[]) from public, anon;
revoke all on function app.extension_reconcile_supplier_operation(uuid,boolean,jsonb) from public, anon;
grant execute on function app.extension_supplier_uncertain(text[]) to authenticated;
grant execute on function app.extension_reconcile_supplier_operation(uuid,boolean,jsonb) to authenticated;

create or replace function app.notify_operation_failure()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  item_no text;
  label text;
  note text;
  body text;
begin
  if TG_TABLE_NAME = 'seller_operations' then
    if app.yahoo_shipping_code_waiting_failure(new)
      and (select coalesce(min(p.finished_at), clock_timestamp()) from app.seller_operations p
           where p.item_id = new.item_id and p.payload->>'trade_key' = new.payload->>'trade_key'
             and app.yahoo_shipping_code_waiting_failure(p)) > clock_timestamp() - interval '7 days' then
      return new;
    end if;
    label := case new.kind
      when 'listing' then '出品'
      when 'shipping_code' then '発送コード取得'
      when 'ship_notice' then '発送連絡'
      when 'verify_shipping' then '発送の受付確認'
      when 'message_sync' then '取引メッセージ取得'
      else new.kind end;
    note := new.result->>'note';
  else
    label := case new.kind
      when 'send' then '仕入れ先へのメッセージ送信'
      when 'read' then '仕入れ先メッセージの取得'
      else new.kind end;
    note := new.note;
    if coalesce(note, '') ~ '取り消' then return new; end if;
  end if;

  select nullif(split_part(i.sku, '-', 1), '') into item_no from app.items i where i.id = new.item_id;
  body := coalesce('【' || item_no || '】', '')
    || label
    || case when new.status = 'uncertain' then 'の結果を確認できません' else 'が止まりました' end
    || coalesce('：' || nullif(btrim(note), ''), '')
    -- 2026-12-09 仕入れ先への送信の uncertain は、拡張機能が後から読み取りだけで確かめる。
    || case when TG_TABLE_NAME = 'supplier_operations' and new.status = 'uncertain' and new.kind = 'send'
         then '（再送しません。あとで自動で確かめます）' else '' end;

  begin
    perform app.record_sale_notice(
      jsonb_build_array('operation-' || new.status, TG_TABLE_NAME, new.id::text)::text,
      new.item_id,
      left(body, 250));
  exception when others then
    -- 通知に失敗しても、拡張機能の結果の記録は止めない。
    raise warning 'operation failure notice skipped: %', sqlerrm;
  end;
  return new;
end
$function$;

-- 送り主（author_role）も上書きする。0.1.401 でメルカリの自分／相手が分かるようになったので、
-- 以前 unknown で保存された同じ文を正しい送り主に直す（従来は本文・名前・時刻だけ更新していた）。
create or replace function app.extension_finish_supplier_operation(p_id uuid, p_status text, p_messages jsonb, p_note text)
returns void
language plpgsql
security definer
set search_path to 'pg_catalog', 'app'
as $function$
declare q app.supplier_operations;begin
 if auth.uid() is null or not app.is_admin() or not exists(select 1 from app.staff where id=app.current_staff_id() and is_active) then raise exception '権限がありません' using errcode='42501';end if;
 select * into q from app.supplier_operations where id=p_id for update;
 if q.id is null or q.status<>'running' or p_status not in ('succeeded','failed','uncertain') then raise exception '結果を確認してください';end if;
 if jsonb_typeof(p_messages) is distinct from 'array' or jsonb_array_length(p_messages)>500 or octet_length(p_messages::text)>2000000 then raise exception '会話の量を確認してください';end if;
 insert into app.marketplace_messages(marketplace,marketplace_item_id,item_id,external_id,author,author_role,body,sent_at)
 select q.marketplace,q.external_id,q.item_id,left(m->>'external_id',200),left(m->>'author',200),case when m->>'author_role' in ('self','other') then m->>'author_role' else 'unknown' end,left(m->>'body',10000),nullif(m->>'sent_at','')::timestamptz from jsonb_array_elements(p_messages) m where nullif(m->>'external_id','') is not null and nullif(m->>'body','') is not null
 on conflict(marketplace,marketplace_item_id,external_id) do update set body=excluded.body,author=excluded.author,author_role=excluded.author_role,sent_at=excluded.sent_at,synced_at=clock_timestamp();
 update app.supplier_operations set status=p_status,finished_at=clock_timestamp(),note=left(p_note,500) where id=q.id;
end $function$;
