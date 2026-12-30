-- 2026-12-30：作業日（予定）が請求書の最初のチェックになり、請求書で選んだ日が「実際に作業した日」になる。予定だけでは請求に入らない。
begin;
do $test$
declare mm uuid; hh uuid; aa uuid; u_mm uuid := gen_random_uuid(); u_hh uuid := gen_random_uuid(); u_aa uuid; r jsonb; inv app.delivery_invoices; w app.bid_work_months; pm date; tm date; d1 date; today date := (now() at time zone 'Asia/Tokyo')::date; n integer;
begin
 if has_table_privilege('authenticated','app.bid_work_months','select') or has_function_privilege('anon','app.bid_invoice_days(uuid,text)','execute')
   or has_function_privilege('authenticated','app.sync_bid_work_from_invoice()','execute') then raise exception 'bid work days are too open'; end if;
 select id into strict hh from app.staff where code='HH'; select id into strict aa from app.staff where code='AA'; select id into strict mm from app.staff where code='DD';
 update app.staff set is_active=true where id in (mm,hh,aa); update app.staff set role='admin' where id=aa;
 delete from app.bid_assignments; delete from app.bid_days_off_months; delete from app.bid_work_months;
 tm := date_trunc('month', today)::date; pm := (tm - interval '1 month')::date;
 insert into app.bid_assignments(staff_id,weekdays,started_on) values (mm,'{1,3,5}',pm + 9),(aa,'{0}',null);
 insert into auth.users(id,email) values (u_mm,'bidw-mm@example.invalid'),(u_hh,'bidw-hh@example.invalid');
 delete from app.profiles where staff_id in (mm,hh); insert into app.profiles(user_id,staff_id) values (u_mm,mm),(u_hh,hh) on conflict (user_id) do update set staff_id=excluded.staff_id;
 select user_id into u_aa from app.profiles where staff_id=aa limit 1;
 insert into app.delivery_invoice_profiles(staff_id,details,enabled,unit_price,tax_percent) values (mm,'{"issuer_name":"株式会社吉光"}',true,500,0),(hh,'{"issuer_name":"新川水紀"}',true,500,0)
  on conflict(staff_id) do update set details=excluded.details,enabled=true,unit_price=500,tax_percent=0;
 select min(d)::date into d1 from generate_series(pm+9, pm+20, interval '1 day') d where extract(dow from d)=1;
 insert into app.bid_days_off_months(staff_id,month,days) values (mm,pm,array[d1]);

 perform set_config('request.jwt.claim.sub',u_hh::text,true); perform set_config('request.jwt.claims',json_build_object('sub',u_hh)::text,true);
 begin perform app.bid_invoice_days(mm,to_char(pm,'YYYY-MM')); raise exception 'others see the days'; exception when insufficient_privilege then null; end;
 if app.bid_invoice_days(hh,to_char(pm,'YYYY-MM')) is not null then raise exception 'not a bidder'; end if;

 perform set_config('request.jwt.claim.sub',u_mm::text,true); perform set_config('request.jwt.claims',json_build_object('sub',u_mm)::text,true);
 r := app.bid_invoice_days(mm,to_char(pm,'YYYY-MM'));
 if r->'worked' <> 'null'::jsonb or r->'planned' @> to_jsonb(d1) or not r->'planned' @> to_jsonb(d1+2) or exists (select 1 from jsonb_array_elements_text(r->'planned') x where x::date < pm+9 or extract(dow from x::date) not in (1,3,5)) then raise exception 'wrong plan: %',r; end if;
 if app.bid_invoice_days(mm,to_char(pm - interval '1 month','YYYY-MM')) is not null then raise exception 'a month before the start'; end if;
 -- 予定だけでは、請求にも実際の日にも入らない。
 if exists (select 1 from app.bid_work_months) or exists (select 1 from app.delivery_invoices where staff_id=mm and billing_month=pm) then raise exception 'the plan was billed'; end if;

 -- 予定と違う日を選んで送る（作業しないはずの d1 と、担当の曜日でない d1+1）。
 r := app.submit_invoice_documents(mm,pm,true,false,today,jsonb_build_array(
   jsonb_build_object('date',d1,'description','ヤフオク入札作業日','quantity',1,'unit_price',2000), jsonb_build_object('date',d1+1,'description','ヤフオク入札作業日','quantity',1,'unit_price',2000),
   jsonb_build_object('date',null,'description','保管料','quantity',1,'unit_price',3000)),'',null);
 select * into inv from app.delivery_invoices where staff_id=mm and billing_month=pm;
 select * into strict w from app.bid_work_months where staff_id=mm and month=pm;
 if w.days <> array[d1,d1+1] or w.recorded_through <> tm - 1 then raise exception 'worked days differ: %',w; end if;
 if (inv.snapshot->>'subtotal')::bigint - (select coalesce(sum((x->>'amount')::bigint),0) from jsonb_array_elements(inv.snapshot->'lines') x) <> 7000 then raise exception 'the bill must count the chosen days only: %',inv.total; end if;
 select count(*) into n from app.v_bid_days where staff_id=mm and day>=pm and day<tm and is_workday and is_recorded; if n<>2 then raise exception 'the day list must follow the invoice: %',n; end if;
 if exists (select 1 from app.v_bid_days where staff_id=mm and day<pm+9) then raise exception 'days before the start'; end if;
 if (select days from app.bid_days_off_months where staff_id=mm and month=pm) <> array[d1] then raise exception 'the plan was rewritten'; end if;
 r := app.bid_invoice_days(mm,to_char(pm,'YYYY-MM')); if r->'worked' <> jsonb_build_array(d1,d1+1) then raise exception 'worked not returned: %',r; end if;

 -- 管理者が直しても、同じ日になる。管理者は作業日（予定）を自分の分として送れない。
 perform set_config('request.jwt.claim.sub',u_aa::text,true); perform set_config('request.jwt.claims',json_build_object('sub',u_aa)::text,true);
 begin perform app.save_my_bid_days_off(to_char(tm,'YYYY-MM'),'{}'); raise exception 'an admin can send'; exception when insufficient_privilege then null; end;
 perform app.submit_invoice_documents(mm,pm,true,false,today,jsonb_build_array(jsonb_build_object('date',d1+2,'description','ヤフオク入札作業日','quantity',1,'unit_price',2000)),'',inv.version);
 if (select days from app.bid_work_months where staff_id=mm and month=pm) <> array[d1+2] then raise exception 'the admin edit was not copied'; end if;

 -- 月の途中で送ると、昨日までが実際の日。今日からは予定のまま。
 perform app.submit_invoice_documents(mm,tm,true,false,today,'[]','',null);
 select * into strict w from app.bid_work_months where staff_id=mm and month=tm;
 if w.recorded_through <> today - 1 or w.days <> '{}' then raise exception 'mid-month record: %',w; end if;
 if exists (select 1 from app.v_bid_days where staff_id=mm and day>=tm and day<today and is_workday) or exists (select 1 from app.v_bid_days where staff_id=mm and day>=today and not is_workday) then raise exception 'mid-month days are wrong'; end if;
 r := app.bid_days_off_overview(); if r->0->'months'->0->'worked' <> '[]'::jsonb or r->0->>'started_on' <> (pm+9)::text then raise exception 'overview: %',r; end if;

 -- 入札の担当でない人の請求書は、何も写さない。任せる前の月も写さない。
 perform app.submit_invoice_documents(hh,pm,true,false,today,'[{"date":null,"description":"手当","quantity":1,"unit_price":1000}]','',null);
 perform app.submit_invoice_documents(mm,(pm - interval '1 month')::date,true,false,today,'[]','',null);
 if (select count(*) from app.bid_work_months) <> 2 then raise exception 'copied too much'; end if;
end $test$;
rollback;
