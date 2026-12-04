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
end $$;
