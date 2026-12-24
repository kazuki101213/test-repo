-- 2026-12-25 ユーザー指示：在庫の「納品担当者からのコメント」は、納品担当者のコメントだけにする（動作不良の報告を混ぜない）。
do $$
declare d text; n text; o text;
begin
  d:=pg_get_viewdef('app.v_inventory_display'::regclass,true);
  o:='
                UNION ALL
                 SELECT raw.malfunction_comment,
                    raw.malfunction_reported_at,
                    NULL::uuid AS uuid
                  WHERE raw.malfunction_reported_by = raw.deliverer_id AND raw.malfunction_comment ~ ''[^[:space:]]''::text';
  if strpos(d,o)=0 then raise exception 'v_inventory_display の置き換え元が見つかりません'; end if;
  n:=replace(d,o,'');
  execute 'create or replace view app.v_inventory_display as '||n;
end $$;
