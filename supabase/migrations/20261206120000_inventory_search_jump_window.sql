-- 2026-12-06 ユーザー指示：在庫も、検索しても一覧を絞り込まず、前後も全部並べたまま、当たった商品が一番上に来るところまでスクロールする。
-- 当たりは本体・付属品どちらにも色を付ける。
-- 約2,900グループを一度に読むと時間切れになるため、当たりの位置の前後だけ（窓）を読む仕組みを足す。
-- 管理の在庫で、絞り込み条件に "jump":true と検索の文字があるときだけ動きが変わる（それ以外は今までどおり）。
--  * 一覧は検索の文字で絞らない（検索の文字以外の条件は今までどおり）。
--  * 'hits'：当たった行（今までの検索の決まり、当たった本体の付属品も含む）の id と、そのグループの並び順（0から）。
--  * 'offset'：読んだ窓の先頭のグループの並び順。"offset" に数を渡せばそこから、渡さなければ最初の当たりの10グループ前から読む。
do $migration$
declare
  definition text := pg_get_functiondef('app.read_inventory_page(text,jsonb,integer,jsonb)'::regprocedure);
  -- "jump" が無いときに null にならないよう、coalesce で false にする。
  jump text := $j$coalesce($1='management' and $2->'jump'='true'::jsonb and btrim(coalesce($2->>'query',''))<>'',false)$j$;
  order_by text := $o$case when $1='delivery' and ($2->>'sort') is distinct from 'serial' then purchased end desc nulls last,lot desc,serial$o$;
  a_old text := $a$matched as materialized (select d,serial from filtered where hit
  union all$a$;
  a_new text := $a$hitset as materialized (select d,serial from filtered where hit
  union all$a$;
  b_old text := $b$ groups as (select serial,$b$;
  c_old text := $c$
 page_groups as (select * from groups order by case when $1='delivery' and ($2->>'sort') is distinct from 'serial' then purchased end desc nulls last,lot desc,serial limit $3),$c$;
  d_old text := $d$'total',(select count(*) from groups),$d$;
  e_old text := $e$md5((select count(*)::text from groups)||':'||$e$;
  f_old text := $f$jsonb_build_object('total',payload->'total','unchanged',true,$f$;
  cnt int;
begin
  foreach cnt in array array[
    (length(definition)-length(replace(definition,a_old,'')))/length(a_old),
    (length(definition)-length(replace(definition,b_old,'')))/length(b_old),
    (length(definition)-length(replace(definition,c_old,'')))/length(c_old),
    (length(definition)-length(replace(definition,d_old,'')))/length(d_old),
    (length(definition)-length(replace(definition,e_old,'')))/length(e_old),
    (length(definition)-length(replace(definition,f_old,'')))/length(f_old)] loop
    if cnt<>1 then raise exception 'Unexpected inventory page definition';end if;
  end loop;
  if strpos(definition,'hitset as materialized')>0 then raise exception 'Already applied';end if;
  definition := replace(definition,a_old,a_new);
  definition := replace(definition,b_old,
    ' matched as materialized (select d,serial from hitset where not '||jump||' union all select d,serial from filtered where '||jump||'),'||chr(10)||b_old);
  definition := replace(definition,c_old,
    chr(10)||' ranked as materialized (select serial,(row_number() over(order by '||order_by||'))-1 rank from groups),'||
    chr(10)||' win as materialized (select case when not '||jump||' then 0'||
    ' when jsonb_typeof($2->''offset'')=''number'' then greatest(least(floor(($2->>''offset'')::numeric),100000)::integer,0)'||
    ' else coalesce((select greatest(min(r.rank)-10,0) from hitset h join ranked r using(serial)),0) end off),'||
    chr(10)||' hit_list as materialized (select coalesce(jsonb_agg(jsonb_build_object(''id'',h.d->>''id'',''rank'',r.rank) order by r.rank,(h.d->>''is_accessory'')::boolean,h.d->>''id''),''[]''::jsonb) hits'||
    ' from hitset h join ranked r using(serial) where '||jump||'),'||
    chr(10)||' page_groups as (select * from groups order by '||order_by||' offset (select off from win) limit $3),');
  definition := replace(definition,d_old,
    d_old||'''offset'',(select off from win),''hits'',case when '||jump||' then (select hits from hit_list) end,');
  definition := replace(definition,e_old,
    e_old||'(select off from win)::text||'':''||coalesce(md5((select hits from hit_list)::text),'''')||'':''||');
  definition := replace(definition,f_old,
    'jsonb_build_object(''total'',payload->''total'',''offset'',payload->''offset'',''hits'',payload->''hits'',''unchanged'',true,');
  execute definition;
end $migration$;

notify pgrst,'reload schema';
