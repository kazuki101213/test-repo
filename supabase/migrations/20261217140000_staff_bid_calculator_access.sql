-- 2026-12-17 ユーザー指示「吉光の入札計算ツール表示させて」：
-- 納品担当者でも、この印がある担当者には納品アプリの入札計算ツールを出す（ヤフオク入札作業を任せた株式会社吉光）。
-- 印を変えられるのは管理者だけ（staff の書き込みは staff_write＝app.is_admin()）。
-- 印のある納品担当者は全在庫を読めないため、計算画面は03時精査と同じ公開の商品データ（public-bid-catalog）を読む。
alter table app.staff add column if not exists can_use_bid_calculator boolean not null default false;
comment on column app.staff.can_use_bid_calculator is '納品担当者でも入札計算ツールを使える（2026-12-17 吉光）。管理者・仕入担当者は印なしで使える。';
update app.staff set can_use_bid_calculator = true
 where id = '6c5d2bef-9a7c-44cb-9c54-ee61be563f2f' and name = '株式会社吉光';
