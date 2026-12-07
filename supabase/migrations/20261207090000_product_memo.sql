-- 2026-12-07 ユーザー指示：商品リストのサイズの右にメモ欄。拡張機能（商品リスト登録）でも金額・利益率の下の行で入れられる。
-- 既にある app.products.memo には昔の取り込みの日付（発売日らしき値）が入っているので触らず、新しく note を作る。
-- 付属品・状態の通り（app.product_options）にも同じメモを持たせる。
alter table app.products add column note text;
alter table app.products add constraint products_note_length check (note is null or char_length(note) <= 500);
alter table app.product_options add column note text;
alter table app.product_options add constraint product_options_note_length check (note is null or char_length(note) <= 500);

notify pgrst, 'reload schema';
