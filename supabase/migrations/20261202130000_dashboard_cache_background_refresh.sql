-- 2026-12-02 続き（ユーザー指示「いろんな人が開いたら重くなる仕様を変えてほしい」）。
-- 今までは「開いた人の数だけ集計が走る」作りで、人が増えるほどDBが重くなった。
-- 変更後：集計は裏の定期実行（3分ごと）がまとめて行い、画面を開いたときはできあがった結果を読むだけにする。
--   ・裏で計算し直すのは、直近12時間に画面で読まれた結果だけ（夜など誰も見ていない時は動かない）。
--   ・画面は15分以内の結果ならそのまま使う（裏の計算でふだんは3分以内の新しさ）。
--   ・15分より古い／まだない（久しぶりに開いた最初の1回）ときだけ、その場で計算する。
--   ・経費を承認した直後（p_fresh）は今までどおりその場で計算し直す。
-- 計算は今までと同じ関数・ビューを、その利用者の権限（authenticated＋その人のログイン情報）で呼ぶので見える範囲は変わらない。

alter table app.dashboard_result_cache add column if not exists read_at timestamptz not null default now();
create index if not exists dashboard_result_cache_read_at on app.dashboard_result_cache (read_at);

-- 読んだら read_at を付ける（1分に1回まで）。裏の計算は read_at が新しい結果だけを対象にする。
create or replace function app.dashboard_cache_get(p_name text, p_args jsonb, p_max_age_seconds integer)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_payload jsonb;
begin
  update app.dashboard_result_cache c set read_at = now()
  where c.user_id = auth.uid() and c.name = p_name and c.args = p_args
    and c.computed_at > now() - make_interval(secs => p_max_age_seconds)
    and c.read_at < now() - interval '1 minute';
  select c.payload into v_payload from app.dashboard_result_cache c
  where c.user_id = auth.uid() and c.name = p_name and c.args = p_args
    and c.computed_at > now() - make_interval(secs => p_max_age_seconds);
  return v_payload;
end $$;

-- 書くときは read_at を変えない（裏の計算が自分で自分を延命しないように）。新しい行だけ今の時刻。
create or replace function app.dashboard_cache_put(p_name text, p_args jsonb, p_payload jsonb)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null then return; end if;
  insert into app.dashboard_result_cache (user_id, name, args, payload, computed_at, read_at)
  values (auth.uid(), p_name, p_args, p_payload, now(), now())
  on conflict (user_id, name, args) do update set payload = excluded.payload, computed_at = excluded.computed_at;
  if random() < 0.05 then
    delete from app.dashboard_result_cache where read_at < now() - interval '1 day';
  end if;
end $$;

create or replace function app.read_dashboard_cached(p_name text, p_args jsonb default '{}'::jsonb, p_fresh boolean default false)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_args jsonb := coalesce(p_args, '{}'::jsonb) - '_role' - '_staff';
  -- 残す鍵には今の権限（役割・担当者）も入れる。権限が変わったら前の結果は使わない。
  v_key jsonb := (coalesce(p_args, '{}'::jsonb) - '_role' - '_staff') || jsonb_build_object('_role', app.current_role()::text, '_staff', app.current_staff_id());
  v_hit jsonb;
  v_result jsonb;
begin
  if v_uid is null then
    raise exception 'ログインしてください。' using errcode = '42501';
  end if;
  if p_name not in ('stock', 'monthly', 'workload', 'purchaser_summary', 'purchase_forecast',
                    'sell_through', 'daily_sales_by_notice', 'amazon_payout_summary') then
    raise exception 'ダッシュボードの項目名が違います：%', p_name using errcode = '22023';
  end if;
  if not coalesce(p_fresh, false) then
    v_hit := app.dashboard_cache_get(p_name, v_key, 900);
    if v_hit is not null then return v_hit -> 'v'; end if;
  end if;
  -- 同じ人の同じ集計は1本ずつ。先に計算した結果ができていればそれを使う。
  perform pg_advisory_xact_lock(hashtextextended('dashboard_cache:' || v_uid::text || ':' || p_name || ':' || v_key::text, 0));
  if not coalesce(p_fresh, false) then
    v_hit := app.dashboard_cache_get(p_name, v_key, 900);
    if v_hit is not null then return v_hit -> 'v'; end if;
  end if;

  v_result := case p_name
    when 'stock' then (select to_jsonb(v) from app.v_stock_summary v limit 1)
    when 'monthly' then coalesce((select jsonb_agg(to_jsonb(v) order by v.month desc)
                                  from app.v_monthly_summary v where v.month is not null), '[]'::jsonb)
    when 'workload' then coalesce((select jsonb_agg(to_jsonb(v) order by v.deliverer_name)
                                   from app.v_deliverer_stock_workload v), '[]'::jsonb)
    when 'purchaser_summary' then app.read_dashboard_purchaser_summary()
    when 'purchase_forecast' then app.read_dashboard_purchase_forecast((v_args ->> 'month')::date)
    when 'sell_through' then app.read_dashboard_sell_through()
    when 'daily_sales_by_notice' then app.read_dashboard_daily_sales_by_notice((v_args ->> 'from')::date, (v_args ->> 'to')::date)
    when 'amazon_payout_summary' then app.read_amazon_payout_summary()
  end;

  perform app.dashboard_cache_put(p_name, v_key, jsonb_build_object('v', v_result));
  return v_result;
end $$;

revoke all on function app.read_dashboard_cached(text, jsonb, boolean) from public, anon;
grant execute on function app.read_dashboard_cached(text, jsonb, boolean) to authenticated;

-- 裏の定期実行：直近12時間に読まれ、2分より古い結果を、その利用者として計算し直す。
-- 1回あたり最大100秒で区切る。前の回が動いている間は何もしない。
create or replace function app.refresh_dashboard_cache()
returns integer language plpgsql volatile set search_path = '' as $$
declare
  r record;
  n integer := 0;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('dashboard_cache:refresh', 0)) then
    return 0;
  end if;
  for r in
    select c.user_id, c.name, c.args from app.dashboard_result_cache c
    where c.read_at > now() - interval '12 hours' and c.computed_at < now() - interval '2 minutes'
    order by c.computed_at
  loop
    exit when clock_timestamp() - now() > interval '100 seconds';
    begin
      perform set_config('request.jwt.claims', jsonb_build_object('sub', r.user_id, 'role', 'authenticated')::text, true);
      set local role authenticated;
      perform app.read_dashboard_cached(r.name, r.args, true);
      reset role;
      n := n + 1;
    exception when others then
      -- 権限が外れた人・計算の失敗はとばす（ロールとログイン情報は中の取り消しで元に戻る）。
      -- 失敗はDBのログに残す（Codex検証の指摘：握りつぶすと気づけない）。
      raise warning 'dashboard-cache-refresh 失敗 user=% name=%: % (%)', r.user_id, r.name, sqlerrm, sqlstate;
    end;
  end loop;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return n;
end $$;

revoke all on function app.refresh_dashboard_cache() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'dashboard-cache-refresh';
select cron.schedule('dashboard-cache-refresh', '*/3 * * * *', $$ set statement_timeout = '170s'; select app.refresh_dashboard_cache(); $$);
-- ↑1回の実行は最大170秒で必ず止める（3分間隔と重ならない。Codex検証の指摘：100秒の区切りは各計算の前にしか見ないため）。
