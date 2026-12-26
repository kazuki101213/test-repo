-- アスクルのログイン切れの知らせを、管理アプリのプッシュ通知から「SNS通知」アプリへまとめる（2026-12-26 ユーザー指示「統合できないかな」）。
-- 拡張機能は今までどおり app.extension_report_askul_login_required() を呼ぶ。記録（sale_notices、1日1回）は残すが、
-- 管理者へのプッシュ（enqueue_admin_push）はしない。DELLの login-alert（5分ごと）が app.askul_login_alerts() で
-- 新しい記録を取りに来て、ほかのログイン通知と同じ「SNS通知」アプリへ送る。
create or replace function app.extension_report_askul_login_required()
returns boolean
language plpgsql security definer set search_path = ''
as $function$
declare notice_id uuid;
begin
  if auth.uid() is null or not app.is_admin() then
    raise exception '管理者認証が必要です' using errcode = '42501';
  end if;
  insert into app.sale_notices(source_key, item_id, message)
  values (
    jsonb_build_array('askul-login-required', ((now() at time zone 'Asia/Tokyo')::date)::text)::text,
    null,
    'アスクルのログインが切れています。DELLのChrome（Browser 1）でアスクルにログインしてください。月曜1時の経費取り込みが止まります。')
  on conflict (source_key) do nothing
  returning id into notice_id;
  return notice_id is not null;
end
$function$;

revoke all on function app.extension_report_askul_login_required() from public, anon;
grant execute on function app.extension_report_askul_login_required() to authenticated;

-- DELLの login-alert が読む：p_after より後のアスクルのログイン切れの記録（古い順、最大10件）。管理者だけ。
create or replace function app.askul_login_alerts(p_after timestamptz)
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
     where n.source_key like '["askul-login-required",%'
       and n.created_at > coalesce(p_after, now() - interval '1 day')
     order by n.created_at
     limit 10;
end
$function$;

revoke all on function app.askul_login_alerts(timestamptz) from public, anon;
grant execute on function app.askul_login_alerts(timestamptz) to authenticated;
notify pgrst, 'reload schema';
