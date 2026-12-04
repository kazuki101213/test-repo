-- 2026-12-04 ユーザー指示「フリマウォッチの通知のボタンに『無視』を追加。押したら以降その商品IDからは通知が来ないように」。
-- 通知の「無視」ボタン（ログインなしで押される）が呼ぶ受け口。削除ボタン（watch_notice_hide_product）と同じ鍵で作った署名（HMAC-SHA256）を確かめて、
-- 出品の商品ID（メルカリの m…、ヤフオクの x… など）を無視リストに入れる。フリマウォッチは無視リストを読み、その商品IDは通知しない（値下げの通知も）。
-- 商品リスト（app.products）は変えない。戻すときは管理者が app.watch_ignored_items の行を消す。

create table if not exists app.watch_ignored_items (
  item_id text primary key check (item_id ~ '^[A-Za-z0-9_-]{1,100}$'),
  ignored_at timestamptz not null default now()
);
alter table app.watch_ignored_items enable row level security;
revoke all on app.watch_ignored_items from public, anon, authenticated;
drop policy if exists watch_ignored_items_admin_read on app.watch_ignored_items;
create policy watch_ignored_items_admin_read on app.watch_ignored_items
  for select to authenticated using (app.is_admin());
drop policy if exists watch_ignored_items_admin_delete on app.watch_ignored_items;
create policy watch_ignored_items_admin_delete on app.watch_ignored_items
  for delete to authenticated using (app.is_admin());
grant select, delete on app.watch_ignored_items to authenticated;

create or replace function public.watch_notice_ignore_item(p_item text, p_sig text)
returns jsonb language plpgsql volatile security definer set search_path to '' as $$
declare v_secret bytea; v_expected text;
begin
  if p_item is null or p_item !~ '^[A-Za-z0-9_-]{1,100}$' or p_sig is null or p_sig !~ '^[0-9a-f]{64}$' then
    raise exception '無視ボタンの内容が正しくありません。' using errcode = '22023';
  end if;
  select secret into v_secret from app.watch_notice_keys where id = 1;
  if v_secret is null then raise exception '無視ボタンの鍵が設定されていません。' using errcode = '42501'; end if;
  v_expected := encode(extensions.hmac(convert_to('watch-ignore:v1:' || p_item, 'UTF8'), v_secret, 'sha256'), 'hex');
  if extensions.digest(v_expected, 'sha256') <> extensions.digest(p_sig, 'sha256') then
    raise exception '無視ボタンの署名が正しくありません。' using errcode = '42501';
  end if;
  insert into app.watch_ignored_items(item_id) values (p_item) on conflict (item_id) do nothing;
  return jsonb_build_object('ignored', true, 'item_id', p_item);
end $$;
revoke all on function public.watch_notice_ignore_item(text, text) from public;
grant execute on function public.watch_notice_ignore_item(text, text) to anon, authenticated;

notify pgrst, 'reload schema';
