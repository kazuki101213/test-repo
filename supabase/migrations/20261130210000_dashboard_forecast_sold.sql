-- 2026-11-30 ユーザー指摘「ダッシュボードの今月仕入の見込利益がおかしい」。
-- 原因：v_inventory_display.expected_profit は「振込想定（未販売分）＋売れた分の利益−仕入合計＋売れた分の原価」。
-- 売れた商品にも振込想定（planned_payout）が残っているため、今月仕入の見込利益（read_dashboard_purchase_forecast、
-- 2026-11-16〜17に追加）では、売れた商品が「実際の利益＋振込想定」と二重に数えられていた
-- （例：2455 実際の利益6,774円＋振込想定16,830円＝23,604円）。
-- 売れた商品は振込想定を足さず、実際の利益だけで数える。在庫見込（v_stock_summary）は未販売だけなので変えない。
create or replace function app.read_dashboard_purchase_forecast(p_month date)
returns jsonb
language plpgsql
stable
set search_path to ''
as $function$
declare
  purchaser_ids uuid[];
begin
  if not coalesce(app.management_reports_allowed(), false) then
    raise exception '閲覧する権限がありません' using errcode = '42501';
  end if;
  if p_month is null or extract(day from p_month) <> 1 then
    raise exception '対象月を確認してください' using errcode = '22023';
  end if;

  purchaser_ids := app.dashboard_purchaser_ids();
  return (
    with forecasts as (
      select i.purchaser_id,
        case
          when i.sold_on is not null
          then coalesce(v.expected_profit, -f.family_cost) - coalesce(i.planned_payout, 0)
          when i.sales_channel in ('メルカリ', 'ヤフオク') and coalesce(i.planned_price, 0) > 0
          then coalesce(v.expected_profit, -f.family_cost) - coalesce(i.planned_payout, 0)
            + app.dashboard_expected_payout(i)
          else v.expected_profit end as profit
      from app.v_financial_families f
      join app.items i on i.id = f.origin_item_id
      join app.v_inventory_display v on v.id = i.id
      where f.origin_purchased_at >= p_month and f.origin_purchased_at < p_month + interval '1 month'
    )
    select jsonb_build_object('all', coalesce(sum(profit), 0),
      'mine', coalesce(sum(profit) filter (where purchaser_id = any(purchaser_ids)), 0))
    from forecasts
  );
end
$function$;
