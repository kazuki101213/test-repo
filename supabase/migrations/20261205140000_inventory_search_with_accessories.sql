-- 2026-12-05 ユーザー指示「在庫の本体情報を検索したときに付属品も出てくるようにして」。
-- 管理の在庫で検索したとき、検索に当たった本体に付いている付属品（items.parent_item_id がその本体）も一緒に出す。
-- 本体との結び付け（parent_item_id）が無い古い付属品は、同じ通番号（lot_seq）の本体が当たったときに出す。
-- 付属品も、検索の文字以外の絞り込み（状態・販売先・日付・担当者など）は同じ条件で判定する。
-- 「付属品名」で検索したときは今までどおり（本体から付属品を広げない）。配送側（delivery）は変えない。
do $migration$
declare
  definition text := pg_get_functiondef('app.read_inventory_page(text,jsonb,integer,jsonb)'::regprocedure);
  old_head text := $old$matched as materialized (select * from data where app.inventory_page_matches(d,$2 #- '{states,marketplace}' #- '{states,sales_channel}',$1)$old$;
  new_head text := $new$filtered as materialized (select data.*,case when btrim(coalesce($2->>'query',''))='' then true else app.inventory_page_matches(d,$2 #- '{states,marketplace}' #- '{states,sales_channel}',$1) end hit from data where app.inventory_page_matches(d,($2 - 'query') #- '{states,marketplace}' #- '{states,sales_channel}',$1)$new$;
  groups_anchor text := $old$ groups as (select serial,$old$;
  matched_cte text := $new$ hit_bodies as materialized (select d->>'id' id,d->>'lot_seq' lot from filtered
   where $1='management' and hit and not (d->>'is_accessory')::boolean
    and btrim(coalesce($2->>'query',''))<>'' and coalesce($2->>'queryField','serial')<>'accessory_name'),
 matched as materialized (select d,serial from filtered where hit
  union all
  select a.d,a.serial from filtered a join app.items rel on rel.id=(a.d->>'id')::uuid
  where not a.hit and (a.d->>'is_accessory')::boolean
   and (rel.parent_item_id::text in (select id from hit_bodies)
    or (rel.parent_item_id is null and a.d->>'lot_seq' in (select lot from hit_bodies)))),
$new$;
begin
  -- 置き換える文字がちょうど1か所ずつあり、まだ置き換えていないときだけ進める（違う形なら中止）。
  if (length(definition)-length(replace(definition, old_head, '')))/length(old_head)<>1
     or (length(definition)-length(replace(definition, groups_anchor, '')))/length(groups_anchor)<>1
     or strpos(definition, $chk$app.inventory_account_filter_matches(d,$2->'states')$chk$)=0
     or strpos(definition,'filtered as materialized')>0 then
    raise exception 'Unexpected inventory search definition';
  end if;
  definition := replace(definition, old_head, new_head);
  definition := replace(definition, groups_anchor, matched_cte || groups_anchor);
  execute definition;
end $migration$;

notify pgrst,'reload schema';
