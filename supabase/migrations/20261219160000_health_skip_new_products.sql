-- 2026-12-19 9:37に登録した商品（EH-HS0J）が、9:40の点検で「毎週の出品可否の確認が済んでいない」と通知された（確認は10:00に済んだ）。
-- まだ一度も確かめていない商品は、登録・変更から日がたっても確かめていないときだけ数える。止まっているときの見張りは今までどおり。
do $$
declare def text; a text;
begin
  def := pg_get_functiondef('app.check_weekly_eligibility_health()'::regprocedure);
  a := 'coalesce(p.amazon_eligibility_checked_at, timestamptz ''2026-12-09 15:00+09'') < now() - interval ''9 days''';
  if position(a in def) = 0 then raise exception 'check_weekly_eligibility_health changed'; end if;
  -- 30分ごとに確かめるので、1日たっても無ければ止まっている
  execute replace(def, a, 'coalesce(p.amazon_eligibility_checked_at + interval ''9 days'', greatest(p.created_at, p.updated_at) + interval ''1 day'') < now()');

  def := pg_get_functiondef('app.check_category_health()'::regprocedure);
  a := '(p.amazon_category_checked_at is null or p.amazon_category_checked_at < now() - interval ''10 days'')';
  if position(a in def) = 0 then raise exception 'check_category_health changed'; end if;
  -- 登録したときに1回、だめなら夜中にもう一度読むので、2日たっても無ければ止まっている
  execute replace(def, a, 'coalesce(p.amazon_category_checked_at + interval ''10 days'', greatest(p.created_at, p.updated_at) + interval ''2 days'') < now()');
end $$;
