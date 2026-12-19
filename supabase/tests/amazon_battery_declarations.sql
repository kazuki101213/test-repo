begin;
do $$
begin
 if has_table_privilege('authenticated','app.amazon_battery_declarations','INSERT') or has_table_privilege('authenticated','app.amazon_battery_declarations','UPDATE') or has_table_privilege('anon','app.amazon_battery_declarations','SELECT') then raise exception 'Client can write battery declarations';end if;
 insert into app.amazon_battery_declarations(asin,battery_count,battery_weight_g) values('B0TEST0001',3,15.5);
 begin insert into app.amazon_battery_declarations(asin,battery_count,battery_weight_g) values('B0TEST0002',0,15);raise exception 'zero count accepted';exception when check_violation then null;end;
 begin insert into app.amazon_battery_declarations(asin,battery_count,battery_weight_g) values('B0TEST0002',1,0);raise exception 'zero weight accepted';exception when check_violation then null;end;
end $$;
-- 商品リストの登録時・週1回の見直しの結果
do $$
declare pid uuid; st jsonb; uid uuid:='99990000-0000-0000-0000-0000000000b1';
begin
 if has_function_privilege('authenticated','app.save_amazon_battery(uuid,boolean)','EXECUTE') or has_function_privilege('anon','app.amazon_battery_status(text)','EXECUTE') then raise exception 'Battery functions too open';end if;
 insert into app.products(asin,model_no,maker,list_price,payout_estimate,shipping_category) values('B0TEST0003','BATTERY-1','SONY',6000,4800,'小') returning id into pid;
 -- 登録前の調べものが済んでいる商品でも、登録した直後の1件目で電池まで読む
 update app.products set amazon_category_checked_at=now(),amazon_package_checked_at=now(),amazon_battery_checked_at=now() where id<>pid;
 insert into app.amazon_size_lookups(asin,checked_at) values('B0TEST0003',now());
 if (select t.id from app.amazon_category_refresh_targets(1) t) is distinct from pid then raise exception 'New product is not read first';end if;
 update app.products set amazon_category_checked_at=now(),amazon_package_checked_at=now() where id=pid;
 if not exists(select 1 from app.amazon_category_refresh_targets(100) where id=pid) then raise exception 'Unchecked battery is not a target';end if;
 perform app.save_amazon_battery(pid,true);
 if exists(select 1 from app.amazon_category_refresh_targets(100) where id=pid) then raise exception 'Checked product is still a target';end if;
 perform app.save_amazon_battery(pid,null);
 if not (select amazon_battery_needed from app.products where id=pid) then raise exception 'Unreadable result erased the answer';end if;
 if app.amazon_battery_status('B0TEST0003') is not null then raise exception 'Non-staff got battery status';end if;
 insert into auth.users(id,email) values(uid,'battery@example.invalid');
 delete from app.profiles where staff_id=(select id from app.staff where code='DD');
 insert into app.profiles(user_id,staff_id) select uid,id from app.staff where code='DD';
 perform set_config('request.jwt.claims',jsonb_build_object('sub',uid,'role','authenticated')::text,true);
 st:=app.amazon_battery_status('B0TEST0003');
 if (st->>'needed')::boolean is not true or st->>'count' is not null then raise exception 'Needed not reported: %',st;end if;
 st:=app.amazon_battery_status('B0TEST0001');
 if (st->>'needed')::boolean or (st->>'count')::int<>3 then raise exception 'Saved value not reported: %',st;end if;
 perform set_config('request.jwt.claims','',true);
 update app.products set asin='B0TEST0004' where id=pid;
 if (select amazon_battery_needed is not null or amazon_battery_checked_at is not null from app.products where id=pid) then raise exception 'Old battery answer kept after ASIN change';end if;
end $$;
set local role authenticated;
do $$ begin if exists(select 1 from app.amazon_battery_declarations) then raise exception 'Non-staff can read';end if;end $$;
reset role;
rollback;
