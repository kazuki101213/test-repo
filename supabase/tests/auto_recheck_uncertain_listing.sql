-- 本番でも流せるテスト：最後に例外 ALL_PASSED で全部取り消す（何も残さない）
\i supabase/migrations/20261211060000_auto_recheck_uncertain_listing.sql
do $$
declare ids uuid[];cases text[]:=array['a','b','c','d','e','f'];r jsonb[]:=array['{}','{"read_check_state":"done","read_check_finished_at":"'||(clock_timestamp()-interval '10 minutes')||'"}','{"auto_read_checks":3}','{}','{"read_check_state":"running","read_check_requested_at":"'||(clock_timestamp()-interval '40 minutes')||'"}','{}']::jsonb[];
 st text[]:=array['uncertain','uncertain','uncertain','uncertain','uncertain','failed'];k int;n int;
 function_result text;
begin
 -- 1商品に1つしか未完了の操作を持てないので、未完了の操作が無い6商品を使う
 select array_agg(id) into ids from (select i.id from app.items i where i.sold_on is null and i.sales_channel is not null
   and not exists(select 1 from app.seller_operations o where o.item_id=i.id and o.status in ('queued','running','uncertain')) limit 6) s;
 if coalesce(array_length(ids,1),0)<6 then raise exception 'テスト用の商品が足りません';end if;
 for k in 1..6 loop
  insert into app.seller_operations(id,item_id,actor_id,kind,channel,account_id,expected_status,expected_updated_at,payload,status,result,finished_at)
  select gen_random_uuid(),i.id,(select id from app.staff limit 1),'listing',i.sales_channel,'test-'||cases[k],i.status,
    case when k=4 then i.updated_at-interval '1 second' else i.updated_at end, -- d：商品が後から更新された
    '{}',st[k],r[k],clock_timestamp()-interval '10 minutes'
  from app.items i where i.id=ids[k];
 end loop;
 n:=app.auto_request_uncertain_listing_checks();
 if (select result->>'read_check_state' from app.seller_operations where account_id='test-a') is distinct from 'queued' then raise exception 'A：対象なのに依頼されていません';end if;
 if (select (result->>'auto_read_checks')::int from app.seller_operations where account_id='test-a')<>1 then raise exception 'A：回数';end if;
 if (select result->>'read_check_state' from app.seller_operations where account_id='test-b')<>'done' then raise exception 'B：30分たっていないのに依頼';end if;
 if (select result->>'read_check_state' from app.seller_operations where account_id='test-c') is not null then raise exception 'C：3回を超えて依頼';end if;
 if (select result->>'read_check_state' from app.seller_operations where account_id='test-d') is not null then raise exception 'D：商品が更新されたのに依頼';end if;
 if (select result->>'read_check_state' from app.seller_operations where account_id='test-e') is distinct from 'queued' then raise exception 'E：止まった確認を依頼し直していません';end if;
 if (select result from app.seller_operations where account_id='test-f')<>'{}' then raise exception 'F：失敗の操作に触れた';end if;
 if exists(select 1 from app.seller_operations where account_id like 'test-%' and status not in ('uncertain','failed')) then raise exception '状態が変わった（出品の再送につながる）';end if;
 raise exception 'ALL_PASSED';
end $$;
