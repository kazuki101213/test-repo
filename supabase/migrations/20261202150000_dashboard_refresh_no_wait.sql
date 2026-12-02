-- 2026-12-02 続き（別のチャットからの指摘、本番のログで確認）。
-- 裏の定期実行（dashboard-cache-refresh）は全員分を1つのトランザクションで計算するので、終わるまで
--   ・書き直した結果の行の鍵（行ロック）
--   ・利用者・項目ごとの順番待ちの鍵（advisory lock）
-- を持ち続ける。そのあいだ画面の読み込みが read_at の更新や順番待ちで待たされることがあった。
-- 対策：
--   ・画面の read_at の更新は、鍵がかかっている行をとばす（skip locked）。読む結果はそのまま返る（読むだけなら待たない）。
--   ・結果の書き込みも、ほかの処理が使用中の行はとばす（skip locked）。計算した結果はそのまま画面に返す。
--   ・計算し直し（p_fresh）は順番待ちの鍵を取らない。裏の定期実行が画面を待たせない。
--   ・後から終わった古い計算で新しい結果を上書きしない（Codex検証の指摘）。computed_at は計算したトランザクションの
--     開始時刻（now()）で、すでにある結果より新しいときだけ書き換える。

create or replace function app.dashboard_cache_get(p_name text, p_args jsonb, p_max_age_seconds integer)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_payload jsonb;
begin
  -- read_at は「最近読まれたか」の目安なので、他の処理が行を使っている間は付けなくてよい（待たない）。
  perform 1 from app.dashboard_result_cache c
  where c.user_id = auth.uid() and c.name = p_name and c.args = p_args
    and c.computed_at > now() - make_interval(secs => p_max_age_seconds)
    and c.read_at < now() - interval '1 minute'
  for update skip locked;
  if found then
    update app.dashboard_result_cache c set read_at = now()
    where c.user_id = auth.uid() and c.name = p_name and c.args = p_args;
  end if;
  select c.payload into v_payload from app.dashboard_result_cache c
  where c.user_id = auth.uid() and c.name = p_name and c.args = p_args
    and c.computed_at > now() - make_interval(secs => p_max_age_seconds);
  return v_payload;
end $$;

create or replace function app.dashboard_cache_put(p_name text, p_args jsonb, p_payload jsonb)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare v_existing timestamptz;
begin
  if auth.uid() is null then return; end if;
  select c.computed_at into v_existing from app.dashboard_result_cache c
  where c.user_id = auth.uid() and c.name = p_name and c.args = p_args
  for update skip locked;
  if found then
    -- now() はこの計算をしたトランザクションの開始時刻。すでにある結果より新しい計算のときだけ書き換える。
    if v_existing <= now() then
      update app.dashboard_result_cache c set payload = p_payload, computed_at = now()
      where c.user_id = auth.uid() and c.name = p_name and c.args = p_args;
    end if;
  elsif not exists (select 1 from app.dashboard_result_cache c
                    where c.user_id = auth.uid() and c.name = p_name and c.args = p_args) then
    insert into app.dashboard_result_cache (user_id, name, args, payload, computed_at, read_at)
    values (auth.uid(), p_name, p_args, p_payload, now(), now())
    on conflict (user_id, name, args) do nothing;
  end if;
  -- 行がほかの処理で使用中のときは書かない（待たない）。その処理が新しい結果を書く。
  if random() < 0.05 then
    -- 古い行の掃除も、使用中の行は待たずにとばす。
    delete from app.dashboard_result_cache d
    where d.ctid in (select c.ctid from app.dashboard_result_cache c
                     where c.read_at < now() - interval '1 day' for update skip locked);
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
  -- 計算し直し（p_fresh：裏の定期実行・経費承認の直後）はこの順番待ちをしない。
  -- 裏の定期実行は全員分を1つのトランザクションで回すので、ここで鍵を持つと終わるまで画面を待たせてしまう。
  if not coalesce(p_fresh, false) then
    perform pg_advisory_xact_lock(hashtextextended('dashboard_cache:' || v_uid::text || ':' || p_name || ':' || v_key::text, 0));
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
