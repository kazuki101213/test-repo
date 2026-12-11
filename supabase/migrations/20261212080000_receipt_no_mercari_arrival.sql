-- 2026-12-12 ユーザー指示：メルカリの取引画面に「配達済み」と出ただけで受取評価を送る設定はいらない（2026-12-06 に足したもの）。
-- 受取評価の送信条件（marketplace_receipt_context の receipt_ready）から 'arrival'（配達済み）だけを外す。
-- アプリで「受取」を押したもの（'received'）、検品済み（'own'）などの条件はそのまま。巡回の対象（拡張機能が回る一覧）も変えない。
do $rewrite$
declare
  src text;
  old_text constant text := E'\n      when p_marketplace=''メルカリ'' and app.mercari_arrival_ready(i) then ''arrival''';
begin
  src := pg_get_functiondef('app.marketplace_receipt_context(app.marketplace,text)'::regprocedure);
  if strpos(src, old_text) = 0 then
    raise exception '配達済みの条件が見つかりません';
  end if;
  execute replace(src, old_text, '');
end
$rewrite$;

notify pgrst, 'reload schema';
