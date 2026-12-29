-- 2026-12-29：入札作業日。自分の担当の日だけ送れる・変更できる・管理者に知らせる・LINEのお願いは自動で動いていない。
begin;
do $test$
declare mm uuid; hh uuid; aa uuid; u_mm uuid := gen_random_uuid(); u_hh uuid := gen_random_uuid(); u_aa uuid; r jsonb; nm date; d1 date; d2 date; bad date; n integer; msg text; v uuid;
begin
 if has_function_privilege('anon','app.save_my_bid_days_off(text,date[])','execute') or has_function_privilege('authenticated','app.bid_calendar_for(uuid)','execute')
   or has_function_privilege('authenticated','app.queue_bid_days_off_reminder()','execute') or has_table_privilege('authenticated','app.bid_days_off_months','select')
   or has_table_privilege('authenticated','app.v_bid_days','select') then raise exception 'bid days off is too open'; end if;
 if exists (select 1 from cron.job where command like '%queue_bid_days_off_reminder%') then raise exception 'the LINE reminder must stay off'; end if;
 select id into strict hh from app.staff where code='HH'; select id into strict aa from app.staff where code='AA';
 select id into mm from app.staff where code='MM';
 if mm is null then mm := (select id from app.staff where code='DD'); end if;
 update app.staff set is_active=true where id in (mm,hh,aa); update app.staff set role='admin' where id=aa;
 delete from app.bid_assignments; delete from app.bid_days_off_months; delete from app.admin_push_events;
 insert into app.bid_assignments values (mm,'{1,3,5}',now()),(aa,'{0}',now());
 insert into auth.users(id,email) values (u_mm,'bid-mm@example.invalid'),(u_hh,'bid-hh@example.invalid');
 delete from app.profiles where staff_id in (mm,hh);
 insert into app.profiles(user_id,staff_id) values (u_mm,mm),(u_hh,hh) on conflict (user_id) do update set staff_id=excluded.staff_id;
 select user_id into u_aa from app.profiles where staff_id=aa limit 1;
 if u_aa is null then u_aa := gen_random_uuid(); insert into auth.users(id,email) values (u_aa,'bid-aa@example.invalid'); insert into app.profiles(user_id,staff_id) values (u_aa,aa) on conflict (user_id) do update set staff_id=excluded.staff_id; end if;

 nm := (date_trunc('month', now() at time zone 'Asia/Tokyo') + interval '1 month')::date;
 select min(d)::date into d1 from generate_series(nm, nm+13, interval '1 day') d where extract(dow from d)=1; d2 := d1+2; bad := d1+1;

 perform set_config('request.jwt.claim.sub',u_hh::text,true); perform set_config('request.jwt.claims',json_build_object('sub',u_hh)::text,true);
 if app.my_bid_calendar() is not null then raise exception 'others see the bid calendar'; end if;
 begin perform app.save_my_bid_days_off(to_char(nm,'YYYY-MM'),array[d1]); raise exception 'others can send'; exception when insufficient_privilege then null; end;
 begin perform app.bid_days_off_overview(); raise exception 'others see the overview'; exception when insufficient_privilege then null; end;

 perform set_config('request.jwt.claim.sub',u_mm::text,true); perform set_config('request.jwt.claims',json_build_object('sub',u_mm)::text,true);
 r := app.my_bid_calendar();
 if jsonb_array_length(r->'months')<>2 or r->'months'->1->>'sent_at' is not null then raise exception 'wrong first calendar: %',r; end if;
 begin perform app.save_my_bid_days_off(to_char(nm,'YYYY-MM'),array[bad]); raise exception 'ng'; exception when raise_exception then if sqlerrm='ng' then raise exception 'an unassigned weekday was saved'; end if; end;
 begin perform app.save_my_bid_days_off(to_char(nm - interval '2 months','YYYY-MM'),'{}'); raise exception 'ng'; exception when raise_exception then if sqlerrm='ng' then raise exception 'a past month was saved'; end if; end;
 begin perform app.save_my_bid_days_off(to_char(nm + interval '1 month','YYYY-MM'),'{}'); raise exception 'ng'; exception when raise_exception then if sqlerrm='ng' then raise exception 'the month after next was saved'; end if; end;
 begin perform app.save_my_bid_days_off(to_char(nm,'YYYY-MM'),array[d1+35]); raise exception 'ng'; exception when raise_exception then if sqlerrm='ng' then raise exception 'a day of another month was saved'; end if; end;

 r := app.save_my_bid_days_off(to_char(nm,'YYYY-MM'),array[d2,d1,d1]);
 if r->'months'->1->'days' <> jsonb_build_array(d1,d2) or r->'months'->1->>'sent_at' is null then raise exception 'not saved: %',r; end if;
 select count(*) into n from app.admin_push_events where kind='bid_days_off' and staff_id=aa; if n<>1 then raise exception 'the owner was not told once: %',n; end if;
 select id into v from app.bid_days_off_months where staff_id=mm;
 msg := app.bid_days_off_message(v);
 if position('月の作業日が届きました。作業しない日は ' in msg)=0 or position('日（月）、' in msg)=0 or position('日（水）です。' in msg)=0 then raise exception 'wrong message: %',msg; end if;
 perform app.save_my_bid_days_off(to_char(nm,'YYYY-MM'),array[d1,d2]);
 if (select count(*) from app.admin_push_events where kind='bid_days_off' and staff_id=aa)<>1 then raise exception 'the same days were notified twice'; end if;
 if (select count(*) from app.v_bid_days where staff_id=mm and not is_workday)<>2 or not exists (select 1 from app.v_bid_days where staff_id=aa and is_owner and weekday=0 and is_workday)
   or exists (select 1 from app.v_bid_days where staff_id=mm and weekday not in (1,3,5)) then raise exception 'the day list is wrong'; end if;

 -- 変更と「なし」。通知は新しい内容の1通だけが送れる。
 perform app.save_my_bid_days_off(to_char(nm,'YYYY-MM'),'{}');
 if app.bid_days_off_message(v) not like '%月の作業日が変わりました。作業しない日はありません。' then raise exception 'wrong changed message: %',app.bid_days_off_message(v); end if;
 delete from app.delivery_push_subscriptions;
 insert into app.delivery_push_subscriptions(staff_id,app_kind,endpoint,p256dh,auth,base_url,enabled,created_at) values (aa,'admin','https://web.push.apple.com/bid-test','k','a','https://bussan-admin.vercel.app/',true,now()-interval '1 day');
 select count(*) filter (where c.eligible) into n from app.claim_admin_push() c where c.kind='bid_days_off';
 if n<>1 then raise exception 'the latest change must be the only notice: %',n; end if;

 -- 過ぎた日は変えられない（今月の1日が過ぎていれば）。
 insert into app.bid_days_off_months(staff_id,month,days)
   select mm, date_trunc('month', x)::date, array[x] from (select ((now() at time zone 'Asia/Tokyo')::date - 1) x) q
   where date_trunc('month', x)=date_trunc('month', now() at time zone 'Asia/Tokyo');
 if found then
  perform app.save_my_bid_days_off(to_char(now() at time zone 'Asia/Tokyo','YYYY-MM'),'{}');
  if (select cardinality(days) from app.bid_days_off_months where staff_id=mm and month=date_trunc('month', now() at time zone 'Asia/Tokyo')::date)<>1 then raise exception 'a past day was changed'; end if;
 end if;

 perform set_config('request.jwt.claim.sub',u_aa::text,true); perform set_config('request.jwt.claims',json_build_object('sub',u_aa)::text,true);
 r := app.bid_days_off_overview();
 if jsonb_array_length(r)<>1 or r->0->>'staff_id'<>mm::text then raise exception 'wrong overview: %',r; end if;
 if r->0->'owner'->'weekdays' <> '[0]'::jsonb or coalesce(r->0->'owner'->>'name','')='' then raise exception 'wrong owner: %',r; end if;

 -- 毎月のお願い（呼んだときだけ動く）：翌月分がまだのときだけ1通。
 delete from app.staff_line_notice_outbox; delete from app.line_groups; delete from app.delivery_line_links where staff_id=mm;
 insert into app.delivery_line_links(staff_id,line_user_id) values (mm,'U'||repeat('9',32)); insert into app.line_groups(group_id,staff_id) values ('C'||repeat('9',32),mm);
 if app.queue_bid_days_off_reminder()<>0 then raise exception 'reminded after it was sent'; end if;
 delete from app.bid_days_off_months where staff_id=mm and month=nm;
 if app.queue_bid_days_off_reminder()<>1 or app.queue_bid_days_off_reminder()<>0 then raise exception 'the reminder must be queued once'; end if;
end $test$;
rollback;
