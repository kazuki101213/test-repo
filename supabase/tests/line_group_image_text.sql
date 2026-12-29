-- 2026-12-29：グループの写真の読み取り結果。二重に借りない・5回まで・取り消しで消える・アプリから読めない。
begin;
do $test$
declare g text := 'C'||repeat('a',32); u text := 'U'||repeat('b',32); i int; o text;
begin
 if has_table_privilege('authenticated','app.line_group_conversation','select') or has_table_privilege('anon','app.line_group_conversation','select')
  or has_table_privilege('authenticated','app.line_group_messages','select') then raise exception 'browser client can read photos'; end if;
 foreach o in array array['app.claim_line_images()','app.save_line_image_text(text,text)'] loop
  if has_function_privilege('authenticated',o,'execute') or has_function_privilege('anon',o,'execute') then raise exception '% is open',o; end if;
  if not has_function_privilege('service_role',o,'execute') then raise exception '% is closed to the webhook',o; end if;
 end loop;
 perform app.record_line_group_event(g,'message',now()-interval '1 hour',u,'200','image',null);
 perform app.record_line_group_event(g,'message',now()-interval '1 hour',u,'201','text','写真です');
 perform app.record_line_group_event(g,'message',now()-interval '8 days',u,'202','image',null);
 if (select image_text from app.line_group_conversation where message_id='200')<>'（写真を読み取り中）'
  or (select image_text from app.line_group_conversation where message_id='201') is not null then raise exception 'waiting photo is not shown'; end if;
 if (select array_agg(message_id) from app.claim_line_images())<>array['200'] then raise exception 'wrong photos were claimed'; end if;
 if exists (select 1 from app.claim_line_images()) then raise exception 'claimed twice'; end if;
 for i in 2..5 loop
  update app.line_group_messages set image_next_at=now()-interval '1 second' where message_id='200';
  if not exists (select 1 from app.claim_line_images()) then raise exception 'attempt % was not claimed',i; end if;
 end loop;
 update app.line_group_messages set image_next_at=now()-interval '1 second' where message_id='200';
 if exists (select 1 from app.claim_line_images()) then raise exception 'tried more than five times'; end if;
 if (select image_text from app.line_group_conversation where message_id='200')<>'（写真を読み取れませんでした）' then raise exception 'failure is not shown'; end if;
 if app.save_line_image_text('200',' ') or app.save_line_image_text('201','x') then raise exception 'saved a wrong text'; end if;
 if not app.save_line_image_text('200','箱の写真') then raise exception 'text was refused'; end if;
 if (select image_text from app.line_group_conversation where message_id='200')<>'箱の写真' then raise exception 'text was not saved'; end if;
 perform app.record_line_group_event(g,'unsend',now(),u,'200');
 if app.save_line_image_text('200','あと') then raise exception 'unsent photo was saved'; end if;
 if (select image_text from app.line_group_messages where message_id='200') is not null then raise exception 'unsent photo text remains'; end if;
end $test$;
rollback;
