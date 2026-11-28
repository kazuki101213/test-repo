-- 2026-11-29 直し：read_amazon_payout_summary は呼んだ人の権限で動くので、中で使う関数も実行できる必要がある。
-- 付け忘れで管理画面のAmazonペイメントが「管理者だけが見られます」になっていた。
-- 中で読む表（amazon_payment_transactions / amazon_payout_groups）は管理者だけ読める（RLS）ので、権限を付けても他の人には中身が出ない。
grant execute on function app.amazon_payout_group_lines(text, text) to authenticated;
