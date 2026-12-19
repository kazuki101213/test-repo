-- listing-memo-notes が読む列は、service_role が読める。書き込みは増やさない。
set role service_role;
select author_id,body,task_kind,created_at from app.item_comments where item_id='00000000-0000-0000-0000-000000000000' order by created_at;
select id,action,created_at from app.inventory_workflow_events where item_id='00000000-0000-0000-0000-000000000000' and action in ('report','report_cancel') order by created_at desc limit 1;
select drive_file_id,sort_order from app.malfunction_report_photos where item_id='00000000-0000-0000-0000-000000000000' and event_id='00000000-0000-0000-0000-000000000000' order by sort_order;
select id,deliverer_id,purchaser_id,memo,malfunction_comment,malfunction_reported_at from app.items limit 0;
select id,name,role,is_active from app.staff limit 0;
select user_id,staff_id from app.profiles limit 0;
reset role;
do $$
declare t text;
begin
 foreach t in array array['item_comments','inventory_workflow_events'] loop
  if has_table_privilege('service_role','app.'||t,'insert') or has_table_privilege('service_role','app.'||t,'update') or has_table_privilege('service_role','app.'||t,'delete') then raise exception 'service_role must not write app.%',t; end if;
 end loop;
end $$;
