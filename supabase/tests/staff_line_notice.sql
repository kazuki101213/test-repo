begin;
do $$
begin
  if has_function_privilege('anon','app.queue_stalled_items_line(uuid)','EXECUTE')
     or has_function_privilege('authenticated','app.claim_staff_line_notice()','EXECUTE')
     or has_function_privilege('authenticated','app.staff_line_notice_recipient(uuid,uuid)','EXECUTE')
     or not has_function_privilege('service_role','app.finish_staff_line_notice(uuid,uuid,text,integer)','EXECUTE') then
    raise exception 'Staff LINE notice privileges wrong';
  end if;
  if has_table_privilege('authenticated','app.staff_line_notice_outbox','SELECT') then
    raise exception 'Outbox readable by authenticated';
  end if;
end $$;
do $$
declare worker_user text; target uuid;
begin
  select user_id::text into strict worker_user from app.profiles where staff_id=(select id from app.staff where code='DD') limit 1;
  select id into strict target from app.staff where code='DD';
  perform set_config('request.jwt.claim.sub',worker_user,true);
  execute 'set local role authenticated';
  begin
    perform app.queue_stalled_items_line(target);
    raise exception 'Worker queued a notice';
  exception when others then
    if sqlerrm not like '%管理者だけ%' then raise; end if;
  end;
  execute 'reset role';
end $$;
rollback;
