-- 2026-11-30 ユーザー指示（ダッシュボード）：
-- ・今月仕入の点数は本体だけ（付属品を数えない）。11月は170点＝本体110点＋付属品60点になっていた。
--   仕入金額は付属品も含めたまま。平均仕入額は「仕入金額÷本体の点数」にそろえる。
-- ・在庫見込・今月仕入の見込利益で、Amazon返送依頼の商品は満額（Amazonで売れる前提）にせず、
--   メルカリで売る前提の振込額（販売想定価格×80%−手数料10%−送料。dashboard_expected_payout と同じ決まり）で数える。
-- ・実績の割合を掛ける補正はしない（ユーザー指示）。

-- 見込みの振込額：Amazon返送依頼はメルカリ前提。それ以外は今までどおり（メルカリ・ヤフオクは出品の決まりどおり）。
create or replace function app.dashboard_stock_payout(item app.items)
returns bigint
language plpgsql
stable
set search_path to ''
as $function$
declare
  as_mercari app.items;
begin
  if item.status = 'Amazon返送依頼' and item.sold_on is null and coalesce(item.planned_price, 0) > 0 then
    as_mercari := item;
    as_mercari.sales_channel := 'メルカリ';
    return app.dashboard_expected_payout(as_mercari);
  end if;
  return app.dashboard_expected_payout(item);
end
$function$;
revoke all on function app.dashboard_stock_payout(app.items) from public, anon;
grant execute on function app.dashboard_stock_payout(app.items) to authenticated, service_role;

do $migration$
declare
  d text; nd text;
begin
  -- 月別：仕入数は本体だけ、平均仕入額は仕入金額÷本体数。
  d := pg_get_viewdef('app.v_monthly_summary'::regclass);
  nd := replace(d, 'count(*) AS "仕入数"', 'count(*) FILTER (WHERE (NOT items.is_accessory)) AS "仕入数"');
  nd := replace(nd, '(avg(items.cost_amount))::bigint AS "平均仕入額"',
    '((sum(items.cost_amount) / (NULLIF(count(*) FILTER (WHERE (NOT items.is_accessory)), 0))::numeric))::bigint AS "平均仕入額"');
  if nd = d or position('FILTER (WHERE (NOT items.is_accessory)) AS "仕入数"' in nd) = 0 or position('NULLIF(count(*) FILTER' in nd) = 0 then
    raise exception 'v_monthly_summary の置き換え箇所が見つかりません';
  end if;
  execute 'create or replace view app.v_monthly_summary as ' || nd;

  -- 在庫見込：返送依頼はメルカリ前提の振込額。
  d := pg_get_viewdef('app.v_stock_summary'::regclass);
  nd := replace(d, 'app.dashboard_expected_payout(i_1.*) AS planned_payout', 'app.dashboard_stock_payout(i_1.*) AS planned_payout');
  if nd = d then raise exception 'v_stock_summary の置き換え箇所が見つかりません'; end if;
  execute 'create or replace view app.v_stock_summary as ' || nd;

  -- 担当者ごとのまとめ：仕入数は本体だけ、在庫見込は返送依頼をメルカリ前提。
  d := pg_get_functiondef('app.read_dashboard_purchaser_summary()'::regprocedure);
  nd := replace(d, 'count(*) "仕入数", sum(cost_amount) "仕入金額"', 'count(*) filter (where not is_accessory) "仕入数", sum(cost_amount) "仕入金額"');
  nd := replace(nd, 'app.dashboard_expected_payout(i) as planned_payout', 'app.dashboard_stock_payout(i) as planned_payout');
  if position('filter (where not is_accessory) "仕入数"' in nd) = 0 or position('app.dashboard_stock_payout(i) as planned_payout' in nd) = 0 then
    raise exception 'read_dashboard_purchaser_summary の置き換え箇所が見つかりません';
  end if;
  execute nd;

  -- 今月仕入の見込利益：売れていない返送依頼もメルカリ前提。
  d := pg_get_functiondef('app.read_dashboard_purchase_forecast(date)'::regprocedure);
  nd := replace(d,
    $old$when i.sales_channel in ('メルカリ', 'ヤフオク') and coalesce(i.planned_price, 0) > 0
          then coalesce(v.expected_profit, -f.family_cost) - coalesce(i.planned_payout, 0)
            + app.dashboard_expected_payout(i)$old$,
    $new$when (i.sales_channel in ('メルカリ', 'ヤフオク') or i.status = 'Amazon返送依頼') and coalesce(i.planned_price, 0) > 0
          then coalesce(v.expected_profit, -f.family_cost) - coalesce(i.planned_payout, 0)
            + app.dashboard_stock_payout(i)$new$);
  if nd = d then raise exception 'read_dashboard_purchase_forecast の置き換え箇所が見つかりません'; end if;
  execute nd;
end
$migration$;
