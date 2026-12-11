-- 2026-12-11 再発防止（2568 ヤフオク出品「出品中一覧を確認できません」）
-- ① 出品ボタンを押す前（拡張機能が result.before_publish=true を付けたもの）に、
--    一時的な読み取り失敗で止まった出品は、1回だけ自動でやり直す。通知はやり直せなかったときだけ。
-- ② 順番待ち・処理中のまま止まっている操作を知らせる（1操作1回）。

create or replace function app.listing_auto_retry_eligible(o app.seller_operations)
returns boolean
language sql
stable
set search_path to 'pg_catalog', 'app'
as $$
  select o.kind = 'listing' and o.status = 'failed'
    and o.result->>'before_publish' = 'true'
    and o.result->>'auto_retry_id' is null and o.result->>'auto_retry_skipped' is null
    and o.created_at > clock_timestamp() - interval '2 hours'
    and (o.result->>'phase' = 'choose_yahoo_end'
      or coalesce(o.result->>'note', '') ~ '読み込みが(時間切れ|完了していません)')
    -- 自動のやり直しで作った操作は、もう一度はやり直さない
    and not exists (select 1 from app.seller_operations p where p.result->>'auto_retry_id' = o.id::text);
$$;
revoke all on function app.listing_auto_retry_eligible(app.seller_operations) from public, anon, authenticated;

create or replace function app.auto_retry_listing_failures()
returns integer
language plpgsql
security definer
set search_path to 'pg_catalog', 'app'
as $$
declare
  o app.seller_operations;
  i app.items;
  new_id uuid;
  reason text;
  item_no text;
  n integer := 0;
begin
  for o in
    select * from app.seller_operations q
    where q.kind = 'listing' and q.status = 'failed'
      and q.finished_at < clock_timestamp() - interval '2 minutes'
      and app.listing_auto_retry_eligible(q)
    order by q.finished_at
    for update skip locked
  loop
    select * into i from app.items where id = o.item_id for update;
    reason := case
      when i.id is null then '商品がありません'
      when i.sold_on is not null or i.status <> o.expected_status then '商品の状態が変わっています'
      when i.updated_at is distinct from o.expected_updated_at then '商品が更新されています'
      when i.sales_channel is distinct from o.channel then '販売先が変わっています'
      when app.listing_account_for(i) is distinct from o.account_id then '出品アカウントが変わっています'
      when not app.listing_photos_approved(i.id) then '商品写真の承認がありません'
      when exists (select 1 from app.seller_operations p where p.item_id = i.id and p.status in ('queued', 'running', 'uncertain')) then '別の操作が残っています'
      else null end;
    if reason is null then
      new_id := gen_random_uuid();
      insert into app.seller_operations (id, item_id, actor_id, kind, channel, account_id, expected_status, expected_updated_at, payload)
      values (new_id, i.id, o.actor_id, o.kind, o.channel, o.account_id, i.status, i.updated_at, o.payload);
      update app.seller_operations
         set result = result || jsonb_build_object('auto_retry_id', new_id::text, 'auto_retried_at', clock_timestamp())
       where id = o.id;
      n := n + 1;
    else
      update app.seller_operations
         set result = result || jsonb_build_object('auto_retry_skipped', reason, 'auto_retried_at', clock_timestamp())
       where id = o.id;
      select nullif(split_part(i.sku, '-', 1), '') into item_no;
      perform app.record_sale_notice(
        jsonb_build_array('operation-failed', 'seller_operations', o.id::text)::text,
        o.item_id,
        left(coalesce('【' || item_no || '】', '') || '出品が止まりました：' || coalesce(nullif(btrim(o.result->>'note'), ''), '理由不明')
          || '（自動のやり直しはしていません：' || reason || '）', 250));
    end if;
  end loop;

  -- 見張り：順番待ちが20分以上、処理中が出品40分・ほか15分以上（1操作1回）
  for o in
    select * from app.seller_operations q
    where (q.status = 'queued' and q.created_at < clock_timestamp() - interval '20 minutes'
           and q.created_at > clock_timestamp() - interval '2 days')
       or (q.status = 'running' and q.claimed_at < clock_timestamp()
           - case when q.kind = 'listing' then interval '40 minutes' else interval '15 minutes' end
           and q.claimed_at > clock_timestamp() - interval '2 days')
  loop
    select nullif(split_part(x.sku, '-', 1), '') into item_no from app.items x where x.id = o.item_id;
    perform app.record_sale_notice(
      jsonb_build_array('operation-stuck-' || o.status, 'seller_operations', o.id::text)::text,
      o.item_id,
      left(coalesce('【' || item_no || '】', '')
        || case o.kind when 'listing' then '出品' when 'shipping_code' then '発送コード取得' when 'ship_notice' then '発送連絡'
             when 'verify_shipping' then '発送の受付確認' when 'message_sync' then '取引メッセージ取得' else o.kind end
        || case when o.status = 'queued' then 'が20分以上始まりません。Chromeと拡張機能が動いているか確認してください'
                else 'が処理中のまま止まっています。Chromeの画面を確認してください' end, 250));
  end loop;
  return n;
end
$$;
revoke all on function app.auto_retry_listing_failures() from public, anon, authenticated;

-- 自動でやり直す失敗は、その場では通知しない（やり直せなかったときに上の関数が通知する）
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
    if app.listing_auto_retry_eligible(new) then
      return new;
    end if;
    if app.yahoo_shipping_code_waiting_failure(new)
      and (select coalesce(min(p.finished_at), clock_timestamp()) from app.seller_operations p
           where p.item_id = new.item_id and p.payload->>'trade_key' = new.payload->>'trade_key'
             and app.yahoo_shipping_code_waiting_failure(p)) > clock_timestamp() - interval '7 days' then
      return new;
    end if;
    if new.kind = 'shipping_code' and new.status = 'failed' and new.channel = 'メルカリ'
      and new.result->>'note' = '購入者の支払い待ちです（支払い確認中）。コードは発行していません'
      and (select coalesce(min(p.finished_at), clock_timestamp()) from app.seller_operations p
           where p.item_id = new.item_id and p.payload->>'trade_key' = new.payload->>'trade_key'
             and p.kind = 'shipping_code' and p.status = 'failed'
             and p.result->>'note' = '購入者の支払い待ちです（支払い確認中）。コードは発行していません') > clock_timestamp() - interval '7 days' then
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
    || case when TG_TABLE_NAME = 'supplier_operations' and new.status = 'uncertain' and new.kind = 'send'
         then '（再送しません。あとで自動で確かめます）' else '' end;

  begin
    perform app.record_sale_notice(
      jsonb_build_array('operation-' || new.status, TG_TABLE_NAME, new.id::text)::text,
      new.item_id,
      left(body, 250));
  exception when others then
    raise warning 'operation failure notice skipped: %', sqlerrm;
  end;
  return new;
end
$function$;

-- 予備：自動やり直しの定期実行が止まっていたら、別の定期実行（10分ごと）が20分後に通常の通知を出す
create or replace function app.auto_request_uncertain_listing_checks()
 returns integer
 language plpgsql
 security definer
 set search_path to 'pg_catalog', 'app'
as $function$
declare n integer; f app.seller_operations; item_no text;
begin
 update app.seller_operations o
 set result=(o.result-'last_check_note')||jsonb_build_object(
   'read_check_url',o.result->'read_check_url',
   'read_check_request',gen_random_uuid()::text,'read_check_state','queued','read_check_requested_at',clock_timestamp(),
   'auto_read_checks',coalesce((o.result->>'auto_read_checks')::int,0)+1)
 where o.kind='listing' and o.status='uncertain'
   and o.finished_at<clock_timestamp()-interval '5 minutes' and o.created_at>clock_timestamp()-interval '2 days'
   and coalesce((o.result->>'auto_read_checks')::int,0)<3
   and (o.result->>'read_check_state' is null
     or (o.result->>'read_check_state'='done' and coalesce((o.result->>'read_check_finished_at')::timestamptz,(o.result->>'read_check_requested_at')::timestamptz)<clock_timestamp()-interval '30 minutes')
     or (o.result->>'read_check_state'='running' and (o.result->>'read_check_requested_at')::timestamptz<clock_timestamp()-interval '30 minutes'))
   and exists(select 1 from app.items i where i.id=o.item_id and i.status=o.expected_status and i.updated_at=o.expected_updated_at and i.sales_channel=o.channel and i.sold_on is null);
 get diagnostics n=row_count;
 for f in select * from app.seller_operations q where q.kind='listing' and q.status='failed'
   and q.finished_at<clock_timestamp()-interval '20 minutes' and app.listing_auto_retry_eligible(q)
   for update skip locked  -- 自動やり直しと同時に動いても、先に取った方だけが扱う
 loop
   select nullif(split_part(x.sku,'-',1),'') into item_no from app.items x where x.id=f.item_id;
   update app.seller_operations set result=result||jsonb_build_object('auto_retry_skipped','自動のやり直しが動いていません','auto_retried_at',clock_timestamp()) where id=f.id;
   perform app.record_sale_notice(jsonb_build_array('operation-failed','seller_operations',f.id::text)::text,f.item_id,
     left(coalesce('【'||item_no||'】','')||'出品が止まりました：'||coalesce(nullif(btrim(f.result->>'note'),''),'理由不明')||'（自動のやり直しが動いていません）',250));
 end loop;
 return n;
end $function$;

select cron.schedule('auto-retry-listing-failures', '*/5 * * * *', $$ select app.auto_retry_listing_failures(); $$);
