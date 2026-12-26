-- メルカリ・ヤフオクのログイン切れ：3時間に1回、対象サイトだけ、プッシュなし、読み出しは管理者だけ（2026-12-26）
begin;
do $$
begin
  if has_function_privilege('anon','app.login_alerts(timestamptz)','execute')
    or has_function_privilege('anon','app.extension_report_login_required(text,text)','execute') then
    raise exception 'login alert functions are callable by anon';
  end if;
end $$;
select set_config('request.jwt.claim.sub',(select p.user_id from app.profiles p join app.staff s on s.id=p.staff_id where s.role='admin' and s.is_active limit 1)::text,true);
do $$
declare before_push integer; n integer;
begin
  delete from app.sale_notices where source_key like '["login-required",%' or source_key like '["askul-login-required",%';
  select count(*) into before_push from app.admin_push_events;
  if not app.extension_report_login_required('メルカリ','ログイン切れ: 対象サイト外への移動') then raise exception 'Mercari login alert not recorded'; end if;
  if app.extension_report_login_required('メルカリ','again') then raise exception 'Second Mercari alert in the same 3 hours was recorded'; end if;
  update app.sale_notices set created_at = now() - interval '3 hours 1 minute' where source_key like '["login-required", "メルカリ",%';
  if not app.extension_report_login_required('メルカリ','after 3 hours') then raise exception 'Mercari alert after 3 hours was not recorded'; end if;
  if not app.extension_report_login_required('ヤフオク','ログイン画面') then raise exception 'Yahoo login alert not recorded'; end if;
  if not app.extension_report_askul_login_required() then raise exception 'Askul alert not recorded'; end if;
  begin
    perform app.extension_report_login_required('ラクマ','x');
    raise exception 'Unsupported site accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform app.extension_report_login_required(null,'x');
    raise exception 'Null site accepted';
  exception when invalid_parameter_value then null;
  end;
  select count(*) into n from app.admin_push_events;
  if n <> before_push then raise exception 'Login alerts pushed to the admin app'; end if;
  select count(*) into n from app.login_alerts(now() - interval '1 hour');
  if n <> 3 then raise exception 'login_alerts returned % rows', n; end if;  -- 3時間前に戻した1件は入らない
  if exists(select 1 from app.login_alerts(now() - interval '1 hour') a where a.message not like '%ログイン%') then
    raise exception 'login_alerts message is wrong';
  end if;
end $$;
select set_config('request.jwt.claim.sub',(select p.user_id from app.profiles p join app.staff s on s.id=p.staff_id where s.role<>'admin' limit 1)::text,true);
do $$
begin
  begin
    perform * from app.login_alerts(now() - interval '1 day');
    raise exception 'Non-admin could read login_alerts';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;
