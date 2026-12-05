-- 2026-12-06 ユーザー指示「メルカリShopsまで読めるように」：仕入れリストの取り込みで、メルカリShopsの購入も受け付ける。
-- Shopsは注文ID（英数字16〜40文字）を商品IDとし、URLは注文画面 https://mercari-shops.com/orders/<注文ID>。仕入先はメルカリのまま。
do $migration$
declare
  imp text := pg_get_functiondef('app.marketplace_purchase_import(text,text,jsonb)'::regprocedure);
  syn text := pg_get_functiondef('app.extension_sync_purchase_drafts(text,text,jsonb,boolean)'::regprocedure);
  imp_old text := $old$when 'ラクマ' then 'https://item.fril.jp/' end || v_id) then v_rejected:=v_rejected+1; continue; end if;$old$;
  imp_new text := $new$when 'ラクマ' then 'https://item.fril.jp/' end || v_id)
      and not (v_site='メルカリ' and v_id ~ '^[A-Za-z0-9]{16,40}$' and r->>'marketplace_url' = 'https://mercari-shops.com/orders/' || v_id)
      then v_rejected:=v_rejected+1; continue; end if;$new$;
  syn_old text := $old$(p_marketplace='メルカリ' and v_url !~ '^https://jp\.mercari\.com/')$old$;
  syn_new text := $new$(p_marketplace='メルカリ' and v_url !~ '^https://jp\.mercari\.com/' and v_url !~ '^https://mercari-shops\.com/orders/[A-Za-z0-9]{16,40}$')$new$;
begin
  -- 置き換える文字がちょうど1か所ずつあるときだけ進める（違う形なら中止）。
  if (length(imp)-length(replace(imp, imp_old, '')))/length(imp_old)<>1
     or (length(syn)-length(replace(syn, syn_old, '')))/length(syn_old)<>1
     or strpos(imp,'mercari-shops')>0 or strpos(syn,'mercari-shops')>0 then
    raise exception 'Unexpected purchase import definition';
  end if;
  execute replace(imp, imp_old, imp_new);
  execute replace(syn, syn_old, syn_new);
end $migration$;

notify pgrst,'reload schema';
