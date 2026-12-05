-- 2026-12-05 拡張機能に頼んだ作業が30分以上始まらない・拡張機能の稼働報告が7時間以上ないときに管理者へ知らせる（Codexと相談して決めた順の1・2番目）。
-- 既存の15分ごとの見張り（check_scheduled_job_health、record_sale_notice で1回だけ）に足す。

-- 拡張機能の稼働報告の表。本番には tools/fleamarket-extension/runtime-status.sql で作られていて、マイグレーションに無かった
-- （テスト用のDBに無い）。本番と同じ形で、無いときだけ作る（本番では何も変わらない）。
create table if not exists app.marketplace_extension_runtime_status (
  profile_id uuid primary key, version text not null, build uuid not null, mode text not null,
  tracking_policy text not null, tracking_hour integer not null, accounts jsonb not null, reported_at timestamptz not null default now());
alter table app.marketplace_extension_runtime_status enable row level security;
revoke all on app.marketplace_extension_runtime_status from public, anon;
grant select, insert, update on app.marketplace_extension_runtime_status to authenticated;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname='app' and tablename='marketplace_extension_runtime_status' and policyname='marketplace_extension_runtime_admin') then
    create policy marketplace_extension_runtime_admin on app.marketplace_extension_runtime_status to authenticated using (app.is_admin()) with check (app.is_admin());
  end if;
end $$;

-- アカウントの並びから「ブラウザ3（メルカリ2）」のような呼び名を作る（ユーザー指定の番号：1=ヤフオク1/Yahoo!フリマ1/ラクマ1、2=メルカリ1/ヤフオク2/Yahoo!フリマ2、3=メルカリ2）。
create or replace function app.extension_browser_label(p_accounts jsonb)
returns text language sql immutable set search_path='' as $$
 select coalesce(
   (select case
      when bool_or(a in ('mercari-2')) then 'ブラウザ3'
      when bool_or(a in ('mercari-1','auctions-2','flea-2')) then 'ブラウザ2'
      when bool_or(a in ('auctions-1','flea-1','rakuma-1')) then 'ブラウザ1'
    end from jsonb_array_elements_text(coalesce(p_accounts,'[]'::jsonb)) a), 'ブラウザ')
  || coalesce('（' || (select string_agg(case a
      when 'mercari-1' then 'メルカリ1' when 'mercari-2' then 'メルカリ2' when 'auctions-1' then 'ヤフオク1' when 'auctions-2' then 'ヤフオク2'
      when 'flea-1' then 'Yahoo!フリマ1' when 'flea-2' then 'Yahoo!フリマ2' when 'rakuma-1' then 'ラクマ1' else a end, '・')
     from jsonb_array_elements_text(coalesce(p_accounts,'[]'::jsonb)) a) || '）', '')
$$;
revoke all on function app.extension_browser_label(jsonb) from public, anon, authenticated;

create or replace function app.check_scheduled_job_health()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  sent integer := 0;
  r record;
  label text;
begin
  for r in
    select account_id, last_success_at, last_error from app.amazon_sale_poll
    where last_success_at is not null and last_success_at < now() - interval '90 minutes'
      and (lease_until is null or lease_until < now())
  loop
    label := replace(r.account_id, 'amazon-', 'Amazon');
    if app.record_sale_notice(
      jsonb_build_array('job-health', 'amazon-sale-poll', r.account_id, r.last_success_at)::text, null,
      left(label || 'の売れた注文の取り込みが止まっています（最後の成功 '
        || to_char(r.last_success_at at time zone 'Asia/Tokyo', 'MM/DD HH24:MI') || '）。売れた商品が取引中にならず、販売通知も届きません'
        || coalesce('｜' || nullif(btrim(r.last_error), ''), ''), 250)) then
      sent := sent + 1;
    end if;
  end loop;

  for r in
    select account_id, last_snapshot_at, last_error from app.amazon_seller_inventory_sync
    where not coalesce(account_suspended, false)
      and last_snapshot_at is not null and last_snapshot_at < now() - interval '30 hours'
      and (lease_until is null or lease_until < now())
  loop
    label := replace(r.account_id, 'amazon-', 'Amazon');
    if app.record_sale_notice(
      jsonb_build_array('job-health', 'amazon-seller-inventory', r.account_id, r.last_snapshot_at)::text, null,
      left(label || 'の出品一覧の取り込みが止まっています（最後の取り込み '
        || to_char(r.last_snapshot_at at time zone 'Asia/Tokyo', 'MM/DD HH24:MI') || '）。在庫とAmazonの出品の照合が古いままです'
        || coalesce('｜' || nullif(btrim(r.last_error), ''), ''), 250)) then
      sent := sent + 1;
    end if;
  end loop;

  for r in
    select account_id, completed_at, last_error from app.amazon_fba_return_sync
    where completed_at is not null and completed_at < now() - interval '30 hours'
      and (lease_until is null or lease_until < now())
  loop
    label := replace(r.account_id, 'amazon-', 'Amazon');
    if app.record_sale_notice(
      jsonb_build_array('job-health', 'amazon-fba-returns', r.account_id, r.completed_at)::text, null,
      left(label || 'のFBA返品の取り込みが止まっています（最後の完了 '
        || to_char(r.completed_at at time zone 'Asia/Tokyo', 'MM/DD HH24:MI') || '）。返品が在庫に登録されません'
        || coalesce('｜' || nullif(btrim(r.last_error), ''), ''), 250)) then
      sent := sent + 1;
    end if;
  end loop;


  -- 2026-12-05 ユーザー指示「エラーが出ないようにCodexと話し合って改善を続けて」：
  -- 拡張機能に頼んだ作業（出品・発送コード取得・発送連絡・仕入れ先への連絡など）が、30分以上だれにも取られず待ったまま。
  -- 12/4 にブラウザ2・3が閉じていて、2218b の発送コード取得がひと晩止まっていたのを、朝まで誰も気づけなかったため。1件1回。
  for r in
    select 'seller_operations' tbl, o.id, o.kind, o.account_id, o.created_at, o.item_id
      from app.seller_operations o
     where o.status = 'queued' and o.claimed_at is null and o.created_at < now() - interval '30 minutes'
    union all
    select 'supplier_operations', o.id, o.kind, o.account_id, o.created_at, o.item_id
      from app.supplier_operations o
     where o.status = 'queued' and o.claimed_at is null and o.created_at < now() - interval '30 minutes'
  loop
    label := case when r.tbl = 'seller_operations' then case r.kind
        when 'listing' then '出品' when 'shipping_code' then '発送コード取得' when 'ship_notice' then '発送連絡'
        when 'verify_shipping' then '発送の受付確認' when 'message_sync' then '取引メッセージ取得' else r.kind end
      else case r.kind when 'send' then '仕入れ先へのメッセージ送信' when 'read' then '仕入れ先メッセージの取得' else r.kind end end;
    if app.record_sale_notice(
      jsonb_build_array('job-health', 'operation-queued', r.tbl, r.id::text)::text, r.item_id,
      left(coalesce('【' || (select nullif(split_part(i.sku, '-', 1), '') from app.items i where i.id = r.item_id) || '】', '')
        || label || 'が30分以上始まっていません（' || app.extension_browser_label(jsonb_build_array(r.account_id)) || 'の拡張機能が止まっているか、ブラウザが閉じているかもしれません。頼んだのは '
        || to_char(r.created_at at time zone 'Asia/Tokyo', 'MM/DD HH24:MI') || '）', 250)) then
      sent := sent + 1;
    end if;
  end loop;

  -- 拡張機能の稼働報告（内容が変わった時か6時間ごと）が7時間以上ない。止まった回ごとに1回（報告が来れば次の止まりでまた知らせる）。
  for r in
    select s.profile_id, s.accounts, s.reported_at from app.marketplace_extension_runtime_status s
     where s.mode <> 'diagnostic' and s.reported_at < now() - interval '7 hours'
  loop
    if app.record_sale_notice(
      jsonb_build_array('job-health', 'extension-runtime', r.profile_id::text, r.reported_at)::text, null,
      left(app.extension_browser_label(r.accounts) || 'の拡張機能から7時間以上報告がありません（最後 '
        || to_char(r.reported_at at time zone 'Asia/Tokyo', 'MM/DD HH24:MI') || '）。ブラウザが閉じているか、拡張機能が止まっているかもしれません', 250)) then
      sent := sent + 1;
    end if;
  end loop;

  return sent;
end
$$;

revoke all on function app.check_scheduled_job_health() from public, anon, authenticated;

