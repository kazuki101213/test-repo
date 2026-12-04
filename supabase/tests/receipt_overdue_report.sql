-- 受取評価の遅れの報告（2026-12-04）：候補を集める関数が実際に動き、配列を返すこと。
do $$
declare result jsonb := app.receipt_overdue_candidates();
begin
  if jsonb_typeof(result) <> 'array' then raise exception 'receipt_overdue_candidates must return an array'; end if;
  if has_function_privilege('authenticated', 'app.receipt_overdue_candidates()', 'execute') then
    raise exception 'receipt_overdue_candidates must not be callable by app users';
  end if;
  if has_function_privilege('authenticated', 'app.save_receipt_overdue_report(date, jsonb, jsonb, text, text)', 'execute') then
    raise exception 'save_receipt_overdue_report must not be callable by app users';
  end if;
  if not has_function_privilege('authenticated', 'app.receipt_overdue_report_items()', 'execute') then
    raise exception 'receipt_overdue_report_items must be callable by signed-in admins';
  end if;
end $$;
-- 管理者でなければ一覧は読めない。
do $$
begin
  perform app.receipt_overdue_report_items();
  raise exception 'non-admin could read the overdue report';
exception when insufficient_privilege then null;
end $$;

-- 管理者（AA）は読める・担当者（DD）は読めない（実際のログイン状態で確かめる）。
begin;
select set_config('request.jwt.claim.sub',(select p.user_id::text from app.profiles p join app.staff s on s.id=p.staff_id where s.code='AA' limit 1),true);
set local role authenticated;
do $$ begin
  if jsonb_typeof(app.receipt_overdue_report_items()) <> 'array' then raise exception 'admin could not read the overdue report'; end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub',(select p.user_id::text from app.profiles p join app.staff s on s.id=p.staff_id where s.code='DD' limit 1),true);
set local role authenticated;
do $$ begin
  perform app.receipt_overdue_report_items();
  raise exception 'staff could read the overdue report';
exception when insufficient_privilege then null;
end $$;
rollback;
