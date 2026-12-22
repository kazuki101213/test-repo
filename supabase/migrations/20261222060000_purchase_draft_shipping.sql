-- 2026-12-22 ユーザー指示「ヤフオクとかの場合、着払いが多いから、着払いの時は納品担当者への申し送りのところに着払いを書くようにして、自動的に」
-- 仕入れリストの行に、出品ページで読んだ送料の設定を残す（Edge関数 purchase-draft-shipping が書く）。
-- arrival＝着払い、now・later＝着払いではない。読めていなければ null。
alter table app.marketplace_purchase_drafts
  add column if not exists shipping_input text check (shipping_input in ('arrival', 'now', 'later')),
  add column if not exists shipping_checked_at timestamptz;
