-- 3アプリ化 第3段階：持ち主の印は1人だけで、長部のアプリでは AA。決め打ちが残っていないこと。
do $$
begin
  if (select count(*) from app.staff where is_owner) <> 1 then raise exception '持ち主が1人ではありません'; end if;
  if app.owner_staff_id() is distinct from (select id from app.staff where code = 'AA') then raise exception '持ち主が AA ではありません'; end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'app'
                and p.proname in ('catalog_owner_for_staff','default_spare_purchaser','is_delivery_master','is_outsourced_manager','my_catalog_owner','set_product_catalog_owner','send_spare_shipping')
                and p.prosrc ~ '(''AA''|長部一輝)') then
    raise exception '長部の決め打ちが残っています';
  end if;
  begin
    insert into app.staff(code, name, role, is_owner) values ('QZ', 'second owner fixture', 'admin', true);
    raise exception '持ち主を2人にできてしまいます';
  exception when unique_violation then null;
  end;
end $$;
