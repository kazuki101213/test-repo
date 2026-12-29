// 2026-12-02：ダッシュボードの集計はDBが60秒残した結果を使う（read_dashboard_cached）。
// 画面が頼む項目名がDBの許可リストにあること、重い集計を直接読む書き方が残っていないことを確かめる。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const api = fs.readFileSync('apps/admin/src/api.ts', 'utf8');
const sql = fs.readFileSync('supabase/migrations/20261202130000_dashboard_cache_background_refresh.sql', 'utf8');
const allowed = [...sql.match(/p_name not in \(([^)]*)\)/s)[1].matchAll(/'([a-z_]+)'/g)].map(m => m[1]);
const used = [...api.matchAll(/readDashboardCached<[^>]*(?:<[^>]*>[^>]*)*>\('([a-z_]+)'/g)].map(m => m[1]);
assert.deepEqual([...new Set(used)].sort(), [...allowed].sort(), '画面で使う項目とDBの許可リストが一致');
for (const name of allowed) assert.ok(new RegExp(`when '${name}' then`).test(sql), `${name} の計算がある`);
for (const direct of ["from('v_stock_summary')", "from('v_monthly_summary')", "from('v_deliverer_stock_workload')",
  "rpc('read_dashboard_purchaser_summary'", "rpc('read_dashboard_purchase_forecast'", "rpc('read_dashboard_sell_through'",
  "rpc('read_dashboard_daily_sales_by_notice'", "rpc('read_amazon_payout_summary'"]) {
  assert.ok(!api.includes(direct), `直接の読み込みが残っていない：${direct}`);
}
assert.match(sql, /dashboard_cache_get\(p_name, v_key, 900\)/, '15分以内は残した結果を使う');
assert.match(sql, /'_role', app\.current_role\(\)::text, '_staff', app\.current_staff_id\(\)/, '権限が変わったら前の結果を使わない');
assert.match(sql, /pg_advisory_xact_lock/, '同じ集計は1本ずつ');
assert.match(sql, /cron\.schedule\('dashboard-cache-refresh', '\*\/3 \* \* \* \*'/, '裏で3分ごとに計算し直す');
assert.match(sql, /set statement_timeout = '170s'; select app\.refresh_dashboard_cache\(\)/, '1回の裏の計算は170秒で止める');
assert.match(sql, /raise warning 'dashboard-cache-refresh 失敗/, '裏の計算の失敗はログに残す');
assert.match(sql, /read_at > now\(\) - interval '12 hours'/, '直近12時間に読まれた結果だけ');
assert.match(sql, /revoke all on function app\.refresh_dashboard_cache\(\) from public, anon, authenticated/, '裏の計算は画面から呼べない');
assert.match(sql, /security invoker/, '計算は呼んだ人の権限');
const dash = fs.readFileSync('apps/admin/src/pages/Dashboard.tsx', 'utf8');
assert.match(dash, /const fresh = expenseRevision > freshRevision\.current;\s*freshRevision\.current = expenseRevision;/, '経費の承認後の1回だけ計算し直す');
console.log('dashboard cache ok:', allowed.join(', '));
const noWait = fs.readFileSync('supabase/migrations/20261202150000_dashboard_refresh_no_wait.sql', 'utf8');
assert.match(noWait, /for update skip locked/, '画面の read_at の更新は鍵のかかった行で待たない');
assert.match(noWait, /if not coalesce\(p_fresh, false\) then\s+perform pg_advisory_xact_lock/, '計算し直しは順番待ちの鍵を取らない');
assert.match(noWait, /if v_existing <= now\(\) then/, '古い計算で新しい結果を上書きしない');
assert.equal((noWait.match(/skip locked/g) || []).length >= 2, true, '読むときも書くときも待たない');
// 2026-12-29：読み書きを減らすため、裏での計算し直しは止めた。画面は15分以内の結果か、その場の計算を使う。
const reduce = fs.readFileSync('supabase/migrations/20261229100000_reduce_disk_io.sql', 'utf8');
assert.match(reduce, /cron\.unschedule\(jobid\) from cron\.job where jobname = 'dashboard-cache-refresh'/, '裏の計算し直しを止める');
assert.match(noWait, /dashboard_cache_get\(p_name, v_key, 900\)/, '15分以内は残した結果を使う（今の関数）');
