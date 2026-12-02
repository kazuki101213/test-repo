-- 2026-12-02 ダッシュボードが重い（ユーザー指示「重いので改善して」）。
-- 14:20〜14:27 に同じ人がダッシュボードを7分で16回開き、1回ごとに重い集計（合計約4秒分）が走って
-- DB全体が詰まった（ふだん0.1秒の読み込みが20〜37秒）。
-- 対策：集計の結果を「利用者ごと・60秒」DBに残し、60秒以内にもう一度開いたら集計し直さずに返す。
-- 同じ集計を同時に頼まれたら、1本だけ計算して残りはその結果を待って使う。
-- 計算は今までと同じ関数・ビューを、呼んだ人の権限（authenticated）のまま使うので、見える範囲は変わらない。

create table if not exists app.dashboard_result_cache (
  user_id uuid not null,
  name text not null,
  args jsonb not null default '{}'::jsonb,
  payload jsonb not null,
  computed_at timestamptz not null default now(),
  primary key (user_id, name, args)
);
alter table app.dashboard_result_cache enable row level security;
revoke all on app.dashboard_result_cache from public, anon, authenticated;
create index if not exists dashboard_result_cache_computed_at on app.dashboard_result_cache (computed_at);

-- 自分の分だけ読める・書ける（auth.uid() で決める）。
create or replace function app.dashboard_cache_get(p_name text, p_args jsonb, p_max_age_seconds integer)
returns jsonb language sql volatile security definer set search_path = '' as $$
  select c.payload from app.dashboard_result_cache c
  where c.user_id = auth.uid() and c.name = p_name and c.args = p_args
    and c.computed_at > now() - make_interval(secs => p_max_age_seconds);
$$;

create or replace function app.dashboard_cache_put(p_name text, p_args jsonb, p_payload jsonb)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null then return; end if;
  insert into app.dashboard_result_cache (user_id, name, args, payload, computed_at)
  values (auth.uid(), p_name, p_args, p_payload, now())
  on conflict (user_id, name, args) do update set payload = excluded.payload, computed_at = excluded.computed_at;
  -- 古い行は時々まとめて消す（1日より前）。
  if random() < 0.05 then
    delete from app.dashboard_result_cache where computed_at < now() - interval '1 day';
  end if;
end $$;

revoke all on function app.dashboard_cache_get(text, jsonb, integer) from public, anon;
revoke all on function app.dashboard_cache_put(text, jsonb, jsonb) from public, anon;
grant execute on function app.dashboard_cache_get(text, jsonb, integer) to authenticated;
grant execute on function app.dashboard_cache_put(text, jsonb, jsonb) to authenticated;

-- 呼んだ人の権限で動く（security invoker）。中身は今までの関数・ビューそのまま。
-- p_fresh = true は残した結果を使わずに計算し直す（経費を承認した直後など）。
create or replace function app.read_dashboard_cached(p_name text, p_args jsonb default '{}'::jsonb, p_fresh boolean default false)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_args jsonb := coalesce(p_args, '{}'::jsonb);
  -- 残す鍵には今の権限（役割・担当者）も入れる。権限が変わったら前の結果は使わない（Codex検証の指摘）。
  v_key jsonb := coalesce(p_args, '{}'::jsonb) || jsonb_build_object('_role', app.current_role()::text, '_staff', app.current_staff_id());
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
    v_hit := app.dashboard_cache_get(p_name, v_key, 60);
    if v_hit is not null then return v_hit -> 'v'; end if;
  end if;
  -- 同じ人の同じ集計は1本ずつ。先に計算した結果ができていればそれを使う。
  perform pg_advisory_xact_lock(hashtextextended('dashboard_cache:' || v_uid::text || ':' || p_name || ':' || v_key::text, 0));
  if not coalesce(p_fresh, false) then
    v_hit := app.dashboard_cache_get(p_name, v_key, 60);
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
