-- 2026-12-29：担当者のグループへの送信。名前から1人に決まるグループだけ結び付け、送り先は1か所に固定し、断られたら本人へ。
begin;
do $test$
declare dd uuid; other uuid; dd_name text; u text := 'U'||repeat('d',32); link uuid; n uuid; l uuid; k uuid; k2 uuid; f text;
 g text := 'C'||repeat('1',32); g2 text := 'C'||repeat('2',32); g3 text := 'C'||repeat('3',32); t timestamptz := now()-interval '1 hour';
begin
 foreach f in array array['app.line_group_staff_candidate(text)','app.bind_line_group(text,uuid)','app.count_line_group(text,integer)','app.live_line_groups()',
   'app.line_destination(text,uuid,uuid)','app.fix_line_destination(text,uuid,uuid,text)','app.refuse_line_group(text,uuid,uuid)'] loop
  if has_function_privilege('authenticated',f,'execute') or has_function_privilege('anon',f,'execute') then raise exception '% is open to browser clients',f; end if;
  if not has_function_privilege('service_role',f,'execute') then raise exception '% is closed to the webhook',f; end if;
 end loop;
 select id,name into strict dd,dd_name from app.staff where code='DD';
 select id into other from app.staff where code<>'DD' and is_active limit 1;
 delete from app.delivery_line_links where staff_id=dd;
 insert into app.delivery_line_links(staff_id,line_user_id) values(dd,u) returning id into link;

 perform app.record_line_group_event(g,'join',t); perform app.record_line_group_event(g2,'join',t); perform app.record_line_group_event(g3,'join',t);
 perform app.name_line_group(g3,'連絡用グループ'); if exists(select 1 from app.line_group_staff_candidate(g3)) then raise exception 'an unclear group was matched'; end if;
 perform app.name_line_group(g3,'DD 別の人'); if exists(select 1 from app.line_group_staff_candidate(g3)) then raise exception 'a code alone was matched'; end if;
 perform app.name_line_group(g3,dd_name); if exists(select 1 from app.line_group_staff_candidate(g3)) then raise exception 'a name alone was matched'; end if;
 perform app.name_line_group(g,'ｄｄ　'||dd_name||'さん連絡グループ');
 if (select staff_id from app.line_group_staff_candidate(g)) is distinct from dd then raise exception 'the clear group was not matched'; end if;
 update app.line_groups set no_staff=true where group_id=g;
 if exists(select 1 from app.line_group_staff_candidate(g)) or app.bind_line_group(g,dd) then raise exception 'a group kept apart was bound'; end if;
 update app.line_groups set no_staff=false where group_id=g;
 if not (app.record_line_group_event(g,'message',t,u,'900','text','x')->>'bind')::boolean then raise exception 'binding was not requested'; end if;
 if app.bind_line_group(g,other) or not app.bind_line_group(g,dd) then raise exception 'binding is wrong'; end if;
 perform app.name_line_group(g2,'DD '||dd_name);
 if app.bind_line_group(g2,dd) then raise exception 'one staff member got two groups'; end if;

 insert into app.staff_line_notice_outbox(staff_id,body,link_id) values(dd,'試験',link) returning id into n;
 select lease,retry_key into l,k from app.claim_staff_line_notice() where id=n;
 if app.line_destination('notice',n,l) is distinct from jsonb_build_object('sentTo',null,'user',u,'group',g) then raise exception 'choices are wrong: %',app.line_destination('notice',n,l); end if;
 if app.line_destination('notice',n,gen_random_uuid()) is not null or app.line_destination('shipment',n,l) is not null then raise exception 'a stale lease was accepted'; end if;
 if app.fix_line_destination('notice',n,l,g2) is not null then raise exception 'an unbound group was accepted'; end if;
 if app.fix_line_destination('notice',n,l,g)<>g or app.fix_line_destination('notice',n,l,u)<>g then raise exception 'the place moved'; end if;
 k2 := app.refuse_line_group('notice',n,l);
 if k2 is null or k2=k then raise exception 'a refused message kept its retry key'; end if;
 if app.line_destination('notice',n,l) is distinct from jsonb_build_object('sentTo',null,'user',u,'group',null) then raise exception 'a refused group is still offered'; end if;
 if app.fix_line_destination('notice',n,l,u)<>u or app.refuse_line_group('notice',n,l) is not null then raise exception 'direct fallback is wrong'; end if;
 perform app.finish_staff_line_notice(n,l,'sent',200);
 if (select sent_to from app.staff_line_notice_outbox where id=n)<>u then raise exception 'the place was not kept'; end if;
 update app.staff_line_notice_outbox set retry_key=gen_random_uuid() where id=n;
 if (select sent_to is not null or group_refused from app.staff_line_notice_outbox where id=n) then raise exception 'a resend must choose again'; end if;

 perform app.record_line_group_event(g,'leave',now());
 if (select staff_id from app.line_groups where group_id=g) is not null or not app.bind_line_group(g2,dd) then raise exception 'a left group kept its staff member'; end if;
end $test$;
rollback;
