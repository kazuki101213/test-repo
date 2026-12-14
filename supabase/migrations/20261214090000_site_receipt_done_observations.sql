-- 2026-12-14 ユーザー指示（受取評価の件「1」）：
-- 毎朝の「受取評価：遅れ・注意」に出たヤフオクの取引を、拡張機能が取引ナビで見るだけで確かめ、
-- 「取引が完了しました」と出ていれば評価済みとして一覧から外す。
-- アプリのやること（receipt_evaluation_tasks）や予備の行が無い購入（例：2590 のリモコン r1251371984）は、
-- これまで extension_record_site_receipt_done を呼んでも何も残らず、遅れの一覧から消えなかった。
-- サイトで済みと確かめた事実を別に残し、遅れの判定（purchase_receipt_evaluated）で評価済みとみる。
-- 評価の送信はしない。

create table if not exists app.site_receipt_done_observations (
  market text not null,
  marketplace_item_id text not null,
  observed_at timestamptz not null default clock_timestamp(),
  observed_by uuid,
  primary key (market, marketplace_item_id),
  constraint site_receipt_done_observations_item_id check (marketplace_item_id ~ '^[A-Za-z0-9]{6,40}$')
);
alter table app.site_receipt_done_observations enable row level security;
revoke all on app.site_receipt_done_observations from public, anon, authenticated;

create or replace function app.extension_record_site_receipt_done(p_marketplace text, p_item_id text)
 returns integer
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_id text := nullif(btrim(coalesce(p_item_id, '')), '');
  v_market text;
  v_count integer;
begin
  if auth.uid() is null or not app.is_admin() then
    raise exception '管理者認証が必要です' using errcode = '42501';
  end if;
  if p_marketplace not in ('メルカリ', 'ヤフオク', 'ヤフフリ', 'PayPayフリマ', 'ラクマ') then
    raise exception '受取評価の対象外のサイトです' using errcode = '22023';
  end if;
  if v_id is null or v_id !~ '^[A-Za-z0-9]{6,40}$' then
    raise exception '商品IDが不正です' using errcode = '22023';
  end if;
  v_market := app.receipt_purchase_market(p_marketplace::app.marketplace);
  update app.receipt_evaluation_tasks t
     set completed_at = clock_timestamp(),
         completed_by = coalesce(t.completed_by, app.current_staff_id())
    from app.items i
   where i.id = t.item_id
     and t.completed_at is null
     and btrim(i.marketplace_item_id) = v_id
     and app.receipt_purchase_market(i.marketplace) = v_market;
  get diagnostics v_count = row_count;
  insert into app.spare_receipt_evaluation_completions(spare_id, completed_by)
  select s.id, app.current_staff_id()
    from app.spare_accessories s
   where btrim(s.marketplace_item_id) = v_id
     and app.spare_receipt_market(s.marketplace) = v_market
  on conflict (spare_id) do nothing;
  -- 2026-12-14：やることや予備の行が無くても、サイトで済みと確かめた事実を残す（遅れの一覧から外すため）。
  insert into app.site_receipt_done_observations(market, marketplace_item_id, observed_by)
  values (v_market, v_id, app.current_staff_id())
  on conflict (market, marketplace_item_id) do nothing;
  return v_count;
end
$function$;

create or replace function app.purchase_receipt_evaluated(p_market text, p_item_id text)
 returns boolean
 language sql
 stable security definer
 set search_path to ''
as $function$
  select exists (
      select 1 from app.marketplace_extension_receipts r
       where r.marketplace = p_market and r.marketplace_item_id = p_item_id and r.state = 'succeeded')
    or exists (
      select 1 from app.receipt_evaluation_tasks t join app.items i on i.id = t.item_id
       where (t.completed_at is not null or t.marketplace_evaluation_verified_at is not null)
         and i.marketplace_item_id = p_item_id
         and app.receipt_purchase_market(i.marketplace) = p_market)
    or exists (
      select 1 from app.spare_receipt_evaluation_completions c join app.spare_accessories s on s.id = c.spare_id
       where btrim(s.marketplace_item_id) = p_item_id
         and app.spare_receipt_market(s.marketplace) = p_market)
    or exists (
      select 1 from app.site_receipt_done_observations o
       where o.market = p_market and o.marketplace_item_id = p_item_id)
$function$;
