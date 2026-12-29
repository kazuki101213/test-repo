-- 2026-12-29 裏の計算を止めた後、開いた時の計算が8秒の制限で切れ、Amazonの振込などが読み込めなかった（14:25、500が3件）。
-- 重い計算を軽くし終えるまで、裏の計算を10分ごとに戻す（元は3分ごと）。画面は15分以内の結果を使うので、開いた時に待たない。
select cron.schedule('dashboard-cache-refresh', '1-59/10 * * * *', $$ set statement_timeout = '170s'; select app.refresh_dashboard_cache(); $$);
