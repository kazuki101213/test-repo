-- メルカリ・ヤフオクの定期巡回でログインが切れたら「SNS通知」へ（2026-12-26 ユーザー指示「定期巡回で使うから通知させてほしい」）。
-- 拡張機能が巡回でログイン切れ・ログイン画面に当たると extension_report_login_required を呼ぶ。記録はサイトごとに「直近3時間に1回」。
-- 管理アプリのプッシュは出さない。DELLの login-alert が app.login_alerts(p_after) で、アスクルの分と合わせて取りに来る。
create or replace function app.extension_report_login_required(p_site text, p_detail text)
returns boolean
language plpgsql security definer set search_path = ''
as $function$
declare notice_id uuid; jst timestamp := clock_timestamp() at time zone 'Asia/Tokyo';
begin
  if auth.uid() is null or not app.is_admin() then
    raise exception '管理者認証が必要です' using errcode = '42501';
  end if;
  if p_site is null or p_site not in ('メルカリ', 'ヤフオク') then
    raise exception '対象外のサイトです' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('login-required:' || p_site));
  if exists(select 1 from app.sale_notices n
             where n.source_key like left(jsonb_build_array('login-required', p_site, '')::text, -4) || '%'
               and n.created_at > now() - interval '3 hours') then
    return false;
  end if;
  insert into app.sale_notices(source_key, item_id, message)
  values (
    jsonb_build_array('login-required', p_site, to_char(jst, 'YYYY-MM-DD HH24:MI:SS.US'))::text,
    null,
    p_site || 'のログインが切れています（' || left(regexp_replace(coalesce(p_detail, ''), '\s+', ' ', 'g'), 120) || '）')
  on conflict (source_key) do nothing
  returning id into notice_id;
  return notice_id is not null;
end
$function$;

revoke all on function app.extension_report_login_required(text, text) from public, anon;
grant execute on function app.extension_report_login_required(text, text) to authenticated;

-- DELLの login-alert が読む：p_after より後のログイン切れの記録（アスクル・メルカリ・ヤフオク、古い順、最大10件）。管理者だけ。
create or replace function app.login_alerts(p_after timestamptz)
returns table(source_key text, created_at timestamptz, message text)
language plpgsql stable security definer set search_path = ''
as $function$
begin
  if auth.uid() is null or not app.is_admin() then
    raise exception '管理者認証が必要です' using errcode = '42501';
  end if;
  return query
    select n.source_key, n.created_at, n.message
      from app.sale_notices n
     where (n.source_key like '["askul-login-required",%' or n.source_key like '["login-required",%')
       and n.created_at > coalesce(p_after, now() - interval '1 day')
     order by n.created_at
     limit 10;
end
$function$;

revoke all on function app.login_alerts(timestamptz) from public, anon;
grant execute on function app.login_alerts(timestamptz) to authenticated;
notify pgrst, 'reload schema';
