-- 2026-12-29：公式LINEが入ったグループの会話の保存。アプリからは読めず、同じ発言は1件、取り消しで本文が消える。
begin;
do $test$
declare g text := 'C'||repeat('a',32); u text := 'U'||repeat('b',32); t timestamptz := now()-interval '1 hour'; got jsonb; r record; o text;
begin
 foreach o in array array['app.line_groups','app.line_group_members','app.line_group_messages','app.line_group_conversation'] loop
  if has_table_privilege('anon',o,'select') or has_table_privilege('authenticated',o,'select') then raise exception '% is readable by a browser client',o; end if;
 end loop;
 if has_function_privilege('authenticated','app.record_line_group_event(text,text,timestamptz,text,text,text,text)','execute')
  or has_function_privilege('anon','app.name_line_group(text,text,text)','execute') then raise exception 'browser client can write group messages'; end if;
 if not has_function_privilege('service_role','app.record_line_group_event(text,text,timestamptz,text,text,text,text)','execute') then raise exception 'webhook cannot write'; end if;

 if app.record_line_group_event('U'||repeat('a',32),'message',t,u,'1','text','x') is not null then raise exception 'one-to-one chat was accepted'; end if;
 perform app.record_line_group_event(g,'join',t);
 got := app.record_line_group_event(g,'message',t,u,'100','text','こんにちは');
 if got <> '{"group":true,"member":true,"bind":false}' then raise exception 'names must be requested: %',got; end if;
 perform app.name_line_group(g,'テストのグループ'); perform app.name_line_group(g,'表示名',u);
 got := app.record_line_group_event(g,'message',t,u,'100','text','二重');
 if got <> '{"group":false,"member":false,"bind":false}' then raise exception 'known names were requested again: %',got; end if;
 perform app.record_line_group_event(g,'message',t+interval '1 minute',u,'101','image',null);
 if (select count(*) from app.line_group_messages where group_id=g)<>2 then raise exception 'a redelivered message was saved twice'; end if;
 select * into r from app.line_group_conversation where message_id='100';
 if r.body<>'こんにちは' or r.sender<>'表示名' or r.group_name<>'テストのグループ' then raise exception 'conversation is wrong: %',r; end if;

 perform app.record_line_group_event(g,'unsend',now(),u,'100');
 if (select body is not null or unsent_at is null from app.line_group_messages where message_id='100') then raise exception 'unsent text remains'; end if;
 perform app.record_line_group_event(g,'unsend',now(),u,'102');
 perform app.record_line_group_event(g,'message',t,u,'102','text','取り消し済み');
 if (select body from app.line_group_messages where message_id='102') is not null then raise exception 'late text was saved after unsend'; end if;

 perform app.record_line_group_event(g,'leave',now());
 if (select left_at from app.line_groups where group_id=g) is null then raise exception 'leave was not kept'; end if;
 perform app.record_line_group_event(g,'join',now()+interval '1 minute');
 if (select left_at from app.line_groups where group_id=g) is not null then raise exception 'rejoin was not kept'; end if;
end $test$;
rollback;
