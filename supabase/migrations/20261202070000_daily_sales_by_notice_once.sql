-- 2026-12-02 ダッシュボードの日別売上が1本1.4〜2.9秒かかっていた（ユーザー指示「重いので改善して」）。
-- 原因：売れた通知1件ごとに v_financial_sales（販売の一覧 約2,500件）を毎回作り直していた（44件×約66ms）。
-- 対策：販売の一覧を最初に1回だけ作り（fin）、通知の行と「通知がない販売」の両方でそれを使う。結果は変えない。
create or replace function app.read_dashboard_daily_sales_by_notice(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not coalesce(app.management_reports_allowed(), false) then
    raise exception '管理者でログインしてください。' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from + 1 > 36600 then
    raise exception '開始日・終了日を確認してください。期間は100年以内で指定してください。' using errcode = '22023';
  end if;
  return (
    with fin as materialized (
      select v.id, v.sold_on, v.sold_price, v.payout_amount, v.profit, v.is_accessory, v.family_key, v.sku, v.lot_seq
      from app.v_financial_sales v
    ), notices as materialized (
      select distinct on (n.item_id) n.item_id, n.sale_price, (n.created_at at time zone 'Asia/Tokyo')::date notice_day
      from app.sale_notices n where n.item_id is not null and n.cancelled_at is null
      order by n.item_id, n.created_at
    ), notice_events as (
      -- 通知が来た商品：取引中は記録した売値と見込みの利益、販売済は実際の売値と利益。キャンセル等は数えない。
      select i.id, n.notice_day as event_day, i.purchaser_id,
        case when i.status = '販売済' then s.sold_price else n.sale_price end amount,
        case when i.status = '販売済' then s.profit
          else app.dashboard_notice_payout(i, n.sale_price) - coalesce(f.family_cost, i.cost_amount, 0) end profit,
        i.status = '取引中' estimated
      from notices n join app.items i on i.id = n.item_id
      left join lateral (select v.sold_price, v.profit from fin v
        where v.id = i.id order by v.sold_on desc limit 1) s on true
      left join app.v_financial_members m on m.id = i.id
      left join app.v_financial_families f on f.family_key = m.family_key
      where n.notice_day between p_from and p_to
        and (i.status = '取引中'
         or (i.status = '販売済' and not (coalesce(i.sold_price, 0) = 0 and coalesce(i.payout_amount, 0) = 0)))
    ), dated_sales as (
      -- 通知がない販売：これまでどおり販売済の販売日。本体と付属品は同じ商品番号・同じ販売日で1件にまとめる。
      select s.id, s.sold_on, s.sold_price, s.payout_amount, s.profit, s.is_accessory, s.family_key, i.purchaser_id,
        upper(coalesce(substring(s.sku from '^([0-9]+[a-zA-Z]*)[-_]'), s.lot_seq::text)) chart_serial
      from fin s left join app.items i on i.id = s.id
      where s.sold_on between p_from and p_to
        and not exists (select 1 from notice_events e where e.id = s.id)
        and not exists (select 1 from notices n where n.item_id in (s.id, coalesce(i.parent_item_id, s.id)))
        and (nullif(s.family_key, '') is not null
          or not (s.is_accessory and coalesce(s.sold_price, 0) = 0 and coalesce(s.payout_amount, 0) = 0))
    ), dated_groups as (
      select chart_serial, sold_on,
        count(distinct jsonb_build_array(sold_price, payout_amount)) > 1 or bool_or(sold_price is null) conflict,
        (array_agg(id order by is_accessory, id))[1] chosen_id
      from dated_sales group by chart_serial, sold_on
    ), events as (
      select e.event_day, e.amount, e.profit, e.purchaser_id, e.estimated, e.amount is null missing, false conflict, null::text serial
      from notice_events e
      union all
      select g.sold_on, d.sold_price, d.profit, d.purchaser_id, false, false, g.conflict, g.chart_serial
      from dated_groups g join dated_sales d on d.id = g.chosen_id
    ), scopes(scope) as (values ('all'), ('mine')), scoped as (
      select scopes.scope, e.* from events e cross join scopes
      where e.event_day between p_from and p_to
        and (scopes.scope = 'all' or e.purchaser_id = any((select app.dashboard_purchaser_ids())::uuid[]))
    ), totals as (
      select scope, event_day, sum(coalesce(amount, 0)) amount, sum(coalesce(profit, 0)) profit, count(*) count,
        count(*) filter (where estimated) estimated, count(*) filter (where missing) missing
      from scoped where not conflict group by scope, event_day
    ), days as (
      select scopes.scope, d::date as date, coalesce(t.amount, 0) amount, coalesce(t.profit, 0) profit,
        coalesce(t.count, 0) count, coalesce(t.estimated, 0) estimated, coalesce(t.missing, 0) missing
      from scopes cross join generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d
      left join totals t on t.scope = scopes.scope and t.event_day = d::date
    )
    select jsonb_object_agg(scope, jsonb_build_object(
      'days', (select jsonb_agg(jsonb_build_object('date', date, 'amount', amount, 'profit', profit, 'count', count,
          'estimated', estimated, 'missing', missing) order by date) from days d where d.scope = scopes.scope),
      'conflicts', coalesce((select jsonb_agg(distinct s.serial) from scoped s where s.scope = scopes.scope and s.conflict), '[]'::jsonb)
    )) from scopes
  );
end $$;

revoke all on function app.read_dashboard_daily_sales_by_notice(date, date) from public, anon;
grant execute on function app.read_dashboard_daily_sales_by_notice(date, date) to authenticated;
