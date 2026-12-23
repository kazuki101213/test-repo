-- 2026-12-23 ユーザー指示：Amazonへの返送依頼は1日1回でよい（これまで20分ごと）。
-- 毎日10時（日本時間）に1回。待ち行列に仕事があるときだけ関数を呼ぶ条件は今までどおり。
-- 送ったあとの結果の確認・失敗のやり直しも、この1日1回の実行で行う（翌日の実行で確認される）。
select cron.alter_job(jobid, schedule := '0 1 * * *')
from cron.job where jobname = 'amazon-fba-removal-request';
