-- 2026-12-29 ユーザー指示：入札作業日のお願いLINEを毎月送る。毎月25日 10:00（日本時間）に、翌月分がまだの担当者にだけ1通。
select cron.schedule('bid-days-off-reminder','0 1 25 * *','select app.queue_bid_days_off_reminder();');
