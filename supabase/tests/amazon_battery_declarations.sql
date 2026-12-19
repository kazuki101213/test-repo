begin;
do $$
begin
 if has_table_privilege('authenticated','app.amazon_battery_declarations','INSERT') or has_table_privilege('authenticated','app.amazon_battery_declarations','UPDATE') or has_table_privilege('anon','app.amazon_battery_declarations','SELECT') then raise exception 'Client can write battery declarations';end if;
 insert into app.amazon_battery_declarations(asin,battery_count,battery_weight_g) values('B0TEST0001',3,15.5);
 begin insert into app.amazon_battery_declarations(asin,battery_count,battery_weight_g) values('B0TEST0002',0,15);raise exception 'zero count accepted';exception when check_violation then null;end;
 begin insert into app.amazon_battery_declarations(asin,battery_count,battery_weight_g) values('B0TEST0002',1,0);raise exception 'zero weight accepted';exception when check_violation then null;end;
end $$;
set local role authenticated;
do $$ begin if exists(select 1 from app.amazon_battery_declarations) then raise exception 'Non-staff can read';end if;end $$;
reset role;
rollback;
