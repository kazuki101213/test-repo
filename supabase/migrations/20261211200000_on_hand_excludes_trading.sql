-- 2026-12-11 ユーザー指示：ダッシュボード「納品担当者の稼働」の「手元にある在庫」に取引中を数えない。
-- 「取引中・発送前」「取引中・発送済み」の列はそのまま（取引中そのものの数）。手元にある在庫（on_hand）から「発送前」だけ外す。
do $$
declare d text;
begin
  d := pg_get_viewdef('app.v_deliverer_stock_workload_items'::regclass);
  if position('''手元出品''::text, ''発送前''::text, ''手元不良''::text' in d) = 0 then
    raise exception '手元にある在庫の定義が想定と違います';
  end if;
  d := replace(d, '''手元出品''::text, ''発送前''::text, ''手元不良''::text', '''手元出品''::text, ''手元不良''::text');
  execute 'create or replace view app.v_deliverer_stock_workload_items with (security_invoker=true, security_barrier=true) as ' || d;
end $$;
