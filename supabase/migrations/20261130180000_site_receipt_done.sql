-- 2026-11-30 ユーザー指示：アプリとフリマサイトの受取評価の食い違いをなくす。
-- 手で受取評価した取引や、まとめて取引で拡張機能が送らなかった取引は、サイトでは完了なのに
-- アプリの受取評価のやることが残っていた。拡張機能が取引画面で「完了済み」を確かめたら、
-- 同じ購入（サイト＋商品ID）のやること（本体・付属品・予備）をまとめて済みにする。
-- 評価の送信はしない。サイトで済んでいることをアプリに写すだけ。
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
  return v_count;
end
$function$;
revoke all on function app.extension_record_site_receipt_done(text, text) from public, anon;
grant execute on function app.extension_record_site_receipt_done(text, text) to authenticated;
