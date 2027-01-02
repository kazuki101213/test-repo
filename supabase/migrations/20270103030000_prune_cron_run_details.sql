-- 定期処理の実行記録（商品・売上ではない）を7日分だけ残す。毎日4:25（日本時間）。
-- 1日約5,000件・約4MBずつ増え続け、消す仕組みがなかったため（2027-01-03 ユーザー了承）。
-- 本番には 2027-01-03 3:20 に prune_cron_run_details_daily_after_7_days の名前で適用済み。
select cron.schedule('prune-cron-run-details', '25 19 * * *', $$delete from cron.job_run_details where start_time < now() - interval '7 days'$$);
