-- 2026-12-29：毎週月曜の「止まっている品物」。グループがあって1件以上止まっている担当者だけに、1回に1件ずつ入る。
begin;
do $test$
declare dd uuid; hh uuid; ii uuid; it uuid; n integer;
begin
 if has_function_privilege('authenticated','app.queue_weekly_stalled_items_line()','execute') or has_function_privilege('anon','app.queue_weekly_stalled_items_line()','execute') then raise exception 'the weekly list is open to browser clients'; end if;
 select id into strict dd from app.staff where code='DD'; select id into strict hh from app.staff where code='HH'; select id into strict ii from app.staff where code='II';
 delete from app.staff_line_notice_outbox; delete from app.line_groups; delete from app.delivery_line_links where staff_id in (dd,hh,ii);
 update app.staff set is_active=true where id in (dd,hh,ii);
 insert into app.delivery_line_links(staff_id,line_user_id) values(dd,'U'||repeat('d',32)),(hh,'U'||repeat('e',32)),(ii,'U'||repeat('f',32));
 -- dd：グループあり・止まりあり。hh：グループなし・止まりあり。ii：グループあり・止まりなし。
 insert into app.line_groups(group_id,staff_id) values('C'||repeat('d',32),dd),('C'||repeat('f',32),ii);
 create or replace function app.stalled_items_text(p_staff uuid) returns text language sql stable security definer set search_path='' as
  $f$ select '作業が止まっている品物'||E'\n検品中（'||case when code in ('DD','HH') then '10' else '0' end||'件）' from app.staff where id=p_staff $f$;
 n := app.queue_weekly_stalled_items_line();
 if n<>1 or (select count(*) from app.staff_line_notice_outbox where staff_id=dd and state='pending' and link_id is not null)<>1 then raise exception 'wrong people were queued: %',n; end if;
 if app.queue_weekly_stalled_items_line()<>0 then raise exception 'a waiting list was queued twice'; end if;
 update app.staff_line_notice_outbox set state='sent';
 if app.queue_weekly_stalled_items_line()<>1 then raise exception 'the next week was not queued'; end if;
 update app.staff_line_notice_outbox set state='sent'; update app.line_groups set left_at=now();
 if app.queue_weekly_stalled_items_line()<>0 then raise exception 'a left group was used'; end if;
end $test$;
rollback;
