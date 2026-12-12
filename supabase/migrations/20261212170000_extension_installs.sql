-- 2026-12-12 ユーザー指示：拡張機能「Amazon 商品リスト登録」が、どのPCで・どの版で動いているかを管理アプリで分かるようにする。
--   石嶋さんのPCなど、中を見られないPCが新しい版に切り替わっているかを確かめ、古いままなら気づけるように。
--   新しいPCに拡張機能を入れれば、そのPCも自動で一覧に加わる（install_id は拡張機能が初回に作り、そのPCのChromeに保存する）。
-- 拡張機能はログインしていなくても送れる（Edge関数 extension-report が受けて、この関数を service_role で呼ぶ。app スキーマは anon に開けない）。
-- 管理アプリのタブが開いていてログインが分かるときは、Edge関数がトークンを確かめて、誰のPCかも残す。
create table if not exists app.extension_installs (
  install_id uuid primary key,
  extension text not null check (extension in ('amazon-catalog')),
  version text not null check (version ~ '^\d+(\.\d+){0,3}$'),
  update_result text check (char_length(update_result) <= 120),
  update_files text check (char_length(update_files) <= 120),
  platform text check (char_length(platform) <= 40),
  user_id uuid,
  staff_id uuid references app.staff(id) on delete set null,
  label text check (char_length(label) <= 40),
  -- 管理アプリのアカウント（担当者に紐づくもの）のログインが確かめられた知らせの版。「いちばん新しい版」はこれだけで決める
  -- （ログインなしの知らせは version だけを変え、ここは変えない。偽の高い版で正しいPCが古く見えないように。Codex指摘）
  verified_version text check (verified_version ~ '^\d+(\.\d+){0,3}$'),
  verified_at timestamptz,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  version_since timestamptz not null default now()
);
alter table app.extension_installs enable row level security;
drop policy if exists extension_installs_admin_read on app.extension_installs;
create policy extension_installs_admin_read on app.extension_installs for select to authenticated using (app.is_admin());
revoke all on app.extension_installs from anon, authenticated;
grant select on app.extension_installs to authenticated;

create or replace function app.report_extension_install(
  p_install_id uuid, p_extension text, p_version text, p_update_result text default null,
  p_update_files text default null, p_platform text default null, p_user_id uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_user uuid := p_user_id; v_staff uuid;
begin
  if p_install_id is null or p_extension is distinct from 'amazon-catalog' or p_version !~ '^\d+(\.\d+){0,3}$' or char_length(p_version) > 20 then
    raise exception '拡張機能の報告の形が違います';
  end if;
  -- Edge関数は誰でも呼べるので、知らないPCが際限なく増えないようにする（Codex指摘：先着で枠を埋められない・同時の新規で超えない）。
  -- ・新しい行の追加は1つずつ（排他）。・ログインが分からない新しい行は、直近1時間で10件・全体で50件まで。
  -- ・ログインが確かめられた（管理アプリのアカウントの）PCは、それとは別に全体500件まで受け付ける。
  if v_user is not null then
    select p.staff_id into v_staff from app.profiles p where p.user_id = v_user limit 1;
  end if;
  if v_staff is null then v_user := null; end if;  -- 担当者に紐づかないログインは「ログインなし」と同じに扱う
  if not exists (select 1 from app.extension_installs where install_id = p_install_id) then
    perform pg_advisory_xact_lock(hashtext('app.extension_installs.new'));
    if v_staff is null and (
         (select count(*) from app.extension_installs where staff_id is null) >= 50
      or (select count(*) from app.extension_installs where staff_id is null and first_seen_at > now() - interval '1 hour') >= 10) then
      raise exception '拡張機能の報告が多すぎます';
    end if;
    if (select count(*) from app.extension_installs) >= 500 then
      raise exception '拡張機能の報告が多すぎます';
    end if;
  end if;
  insert into app.extension_installs as e (install_id, extension, version, update_result, update_files, platform, user_id, staff_id, verified_version, verified_at)
  values (p_install_id, p_extension, p_version, left(p_update_result, 120), left(p_update_files, 120), left(p_platform, 40), v_user, v_staff,
          case when v_staff is not null then p_version end, case when v_staff is not null then now() end)
  on conflict (install_id) do update set
    version = excluded.version,
    version_since = case when e.version = excluded.version then e.version_since else now() end,
    update_result = excluded.update_result,
    update_files = excluded.update_files,
    platform = coalesce(excluded.platform, e.platform),
    user_id = coalesce(excluded.user_id, e.user_id),
    staff_id = coalesce(excluded.staff_id, e.staff_id),
    verified_version = coalesce(excluded.verified_version, e.verified_version),
    verified_at = coalesce(excluded.verified_at, e.verified_at),
    last_seen_at = now();
end $$;
revoke all on function app.report_extension_install(uuid, text, text, text, text, text, uuid) from public, anon, authenticated;
grant execute on function app.report_extension_install(uuid, text, text, text, text, text, uuid) to service_role;

-- 管理アプリで「どのPCか」の名前（例：Mac、NEC、石嶋さんのPC）を付ける
create or replace function app.set_extension_install_label(p_install_id uuid, p_label text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app.is_admin() then raise exception '管理者権限が必要です'; end if;
  update app.extension_installs set label = nullif(left(btrim(p_label), 40), '') where install_id = p_install_id;
end $$;
revoke all on function app.set_extension_install_label(uuid, text) from public;
grant execute on function app.set_extension_install_label(uuid, text) to authenticated;
