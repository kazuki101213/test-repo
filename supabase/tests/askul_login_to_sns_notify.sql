-- アスクルのログイン切れ：記録は1日1回、管理アプリのプッシュは出さない、DELLの取り出しは管理者だけ（2026-12-26）
begin;
do $$
begin
  if has_function_privilege('anon','app.askul_login_alerts(timestamptz)','execute') then
    raise exception 'askul_login_alerts is callable by anon';
  end if;
end $$;
select set_config('request.jwt.claim.sub',(select p.user_id from app.profiles p join app.staff s on s.id=p.staff_id where s.role='admin' and s.is_active limit 1)::text,true);
do $$
declare before_push integer; n integer; k text;
begin
  delete from app.sale_notices where source_key like '["askul-login-required",%';
  select count(*) into before_push from app.admin_push_events;
  if not app.extension_report_askul_login_required() then raise exception 'First askul login notice was not recorded'; end if;
  if app.extension_report_askul_login_required() then raise exception 'Second askul login notice on the same day was recorded'; end if;
  select count(*) into n from app.admin_push_events;
  if n <> before_push then raise exception 'Askul login notice still pushed to the admin app'; end if;
  select count(*), min(a.source_key) into n, k from app.askul_login_alerts(now() - interval '1 hour') a;
  if n <> 1 or k not like '["askul-login-required",%' then raise exception 'askul_login_alerts returned % rows', n; end if;
  select count(*) into n from app.askul_login_alerts(now() + interval '1 minute');
  if n <> 0 then raise exception 'askul_login_alerts returned rows after p_after'; end if;
end $$;
select set_config('request.jwt.claim.sub',(select p.user_id from app.profiles p join app.staff s on s.id=p.staff_id where s.role<>'admin' limit 1)::text,true);
do $$
begin
  begin
    perform * from app.askul_login_alerts(now() - interval '1 day');
    raise exception 'Non-admin could read askul_login_alerts';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;
