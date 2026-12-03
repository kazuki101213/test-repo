-- 2026-12-03 ユーザー指示「通知のボタンで削除を押すと商品リストから削除してほしい」（案1：後から戻せる消し方）。
-- フリマウォッチの通知に「削除」ボタンを付け、押すとその通知の商品の行を is_active=false にする
-- （管理アプリの商品リストにもフリマウォッチの検索にも出なくなる。完全削除はしない）。
-- ボタンはログインなしで押される（app スキーマは匿名で呼べないので、受け口だけ public に置く）ので、フリマウォッチだけが知る鍵で作った署名（HMAC-SHA256）を確かめる。
-- 鍵の値はデータベースとフリマウォッチのPCにだけ置く（このリポジトリ・ノートには書かない）。

create table if not exists app.watch_notice_keys (
  id smallint primary key check (id = 1),
  secret bytea not null check (length(secret) >= 32),
  created_at timestamptz not null default now()
);
alter table app.watch_notice_keys enable row level security;
revoke all on app.watch_notice_keys from public, anon, authenticated;

-- 戻すときのための記録（どの商品を・いつ外したか）。
create table if not exists app.watch_notice_hidden_log (
  id bigint generated always as identity primary key,
  product_id uuid not null,
  owner_staff_id uuid,
  product_no integer,
  model_no text,
  hidden_at timestamptz not null default now()
);
alter table app.watch_notice_hidden_log enable row level security;
revoke all on app.watch_notice_hidden_log from public, anon, authenticated;
drop policy if exists watch_notice_hidden_log_admin_read on app.watch_notice_hidden_log;
create policy watch_notice_hidden_log_admin_read on app.watch_notice_hidden_log
  for select to authenticated using (app.is_admin());
grant select on app.watch_notice_hidden_log to authenticated;

create or replace function public.watch_notice_hide_product(p_id uuid, p_sig text)
returns jsonb language plpgsql volatile security definer set search_path to '' as $$
declare v_secret bytea; v_expected text; v_row app.products%rowtype;
begin
  if p_id is null or p_sig is null or p_sig !~ '^[0-9a-f]{64}$' then
    raise exception '削除ボタンの内容が正しくありません。' using errcode = '22023';
  end if;
  select secret into v_secret from app.watch_notice_keys where id = 1;
  if v_secret is null then raise exception '削除ボタンの鍵が設定されていません。' using errcode = '42501'; end if;
  v_expected := encode(extensions.hmac(convert_to('watch-hide:v1:' || p_id::text, 'UTF8'), v_secret, 'sha256'), 'hex');
  -- 比べる時間で署名が推測されないよう、両方をハッシュにしてから比べる（Codex指摘）。
  if extensions.digest(v_expected, 'sha256') <> extensions.digest(p_sig, 'sha256') then
    raise exception '削除ボタンの署名が正しくありません。' using errcode = '42501';
  end if;
  update app.products set is_active = false where id = p_id and is_active returning * into v_row;
  if not found then
    return jsonb_build_object('hidden', false, 'reason', '商品リストに無いか、すでに削除済みです');
  end if;
  insert into app.watch_notice_hidden_log(product_id, owner_staff_id, product_no, model_no)
    values (v_row.id, v_row.owner_staff_id, v_row.product_no, v_row.model_no);
  return jsonb_build_object('hidden', true, 'product_no', v_row.product_no, 'model_no', v_row.model_no);
end $$;
revoke all on function public.watch_notice_hide_product(uuid, text) from public;
grant execute on function public.watch_notice_hide_product(uuid, text) to anon, authenticated;

-- 鍵の登録：フリマウォッチのPCが自分の鍵を、管理者のログインで1回だけ登録する（値を人やログに出さないため）。
-- すでに鍵があるときは何もしない（false）。
create or replace function app.watch_notice_set_key(p_hex text)
returns boolean language plpgsql volatile security definer set search_path to '' as $$
begin
  if not app.is_admin() then raise exception '管理者権限が必要です' using errcode = '42501'; end if;
  if p_hex is null or p_hex !~ '^[0-9a-f]+$' or length(p_hex) not between 64 and 256 or length(p_hex) % 2 <> 0 then
    raise exception '鍵の形式が正しくありません' using errcode = '22023'; end if;
  insert into app.watch_notice_keys(id, secret) values (1, decode(p_hex, 'hex')) on conflict (id) do nothing;
  return found;
end $$;
revoke all on function app.watch_notice_set_key(text) from public, anon;
grant execute on function app.watch_notice_set_key(text) to authenticated;
