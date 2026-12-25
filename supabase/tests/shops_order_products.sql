begin;
do $$
declare admin_user text; worker_user text; got jsonb;
begin
  if has_function_privilege('anon','app.save_shops_product(text,text)','EXECUTE') or has_table_privilege('authenticated','app.shops_order_products','INSERT') then
    raise exception 'Shops product privileges wrong';
  end if;
  select user_id::text into strict admin_user from app.profiles where staff_id=(select id from app.staff where code='AA') limit 1;
  select user_id::text into strict worker_user from app.profiles where staff_id=(select id from app.staff where code='DD') limit 1;
  perform set_config('request.jwt.claim.sub',worker_user,true);
  execute 'set local role authenticated';
  begin perform app.save_shops_product('2Jb9BJppVtmPQu5AXJAFPA','2JXXXXabcdef12345678'); raise exception 'Worker saved'; exception when others then if sqlerrm not like '%管理者認証%' then raise; end if; end;
  perform set_config('request.jwt.claim.sub',admin_user,true);
  perform app.save_shops_product('2Jb9BJppVtmPQu5AXJAFPA',null);
  perform app.save_shops_product('2Jb9BJppVtmPQu5AXJAFPA','2JXXXXabcdef12345678');
  perform app.save_shops_product('2Jb9BJppVtmPQu5AXJAFPA',null);
  if (select product_id from app.shops_order_products where order_id='2Jb9BJppVtmPQu5AXJAFPA')<>'2JXXXXabcdef12345678' then raise exception 'Saved product lost'; end if;
  begin perform app.save_shops_product('bad id','x'); raise exception 'Bad id accepted'; exception when others then if sqlerrm not like '%形が違います%' then raise; end if; end;
  got:=app.shops_product_targets('mercari-2');
  if jsonb_typeof(got)<>'array' or got ? '2Jb9BJppVtmPQu5AXJAFPA' then raise exception 'Targets wrong: %',got; end if;
  perform set_config('request.jwt.claim.sub',worker_user,true);
  if not exists(select 1 from app.shops_order_products) then raise exception 'Worker cannot read'; end if;
  execute 'reset role';
end $$;
rollback;
