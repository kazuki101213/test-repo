-- 2026-12-29 ユーザー指示：「作業が止まっている品物」の一覧を、毎週月曜の朝8時（日本時間）に担当者のLINEグループへ送る。
-- 請求書の承認に付く一覧は、これとは別にそのまま残す。グループがない担当者と、止まっている品物が1件もない担当者には送らない。
create function app.queue_weekly_stalled_items_line() returns integer
language plpgsql security definer set search_path='' as $$
declare v_count integer;
begin
  insert into app.staff_line_notice_outbox(staff_id,body,link_id)
  select s.id,t.body,l.id
  from app.line_groups g
  join app.staff s on s.id=g.staff_id and s.is_active
  join app.delivery_line_links l on l.staff_id=s.id and not l.blocked
  cross join lateral (select app.stalled_items_text(s.id) as body offset 0) t
  where g.left_at is null and t.body ~ '（[1-9][0-9]*件）' and char_length(t.body)<=4800
    and not exists (select 1 from app.staff_line_notice_outbox o where o.staff_id=s.id and o.state in ('pending','sending'));
  get diagnostics v_count = row_count;
  return v_count;
end $$;
revoke all on function app.queue_weekly_stalled_items_line() from public,anon,authenticated;
-- cron の時刻は UTC。日曜23:00 UTC = 月曜8:00 日本時間。止めるとき：select cron.unschedule('weekly-stalled-items-line');
select cron.schedule('weekly-stalled-items-line','0 23 * * 0','select app.queue_weekly_stalled_items_line();');
