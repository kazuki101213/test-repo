-- 2026-12-03 ユーザー指示：「売れました」通知の売上の隣に、利益の金額だけ表示する。
-- 例：Amazon2（FBA）で売れました｜【2481】DBR-W1009｜29,800円｜9,902円／33.2%（「利益」の文字は付けない。利益率は売値に対する割合、小数1桁。ダッシュボードと同じ「金額／率」）
-- 利益は、ダッシュボードの日別売上（read_dashboard_daily_sales_by_notice）の取引中の見込み利益と同じ計算：
--   app.dashboard_notice_payout(商品, 売値) − 仕入（本体＋付属品の合計、なければ本体の仕入）。
-- 「売れました」通知はAmazon（record_amazon_sale_page）・フリマ（observe_fleamarket_sale_notice）とも
-- 売値付きの record_sale_notice(4引数) を通るので、ここで足せば両方に出る。利益が出せないとき（売値・振込見込みが不明）は今までどおり。
create or replace function app.record_sale_notice(p_key text, p_item uuid, p_message text, p_price bigint)
returns boolean
language plpgsql
security definer
set search_path to ''
as $$
declare created boolean; message text := p_message; profit bigint; suffix text;
begin
  if p_item is not null and p_price between 1 and 999999999 and p_message like '%で売れました%' then
    select app.dashboard_notice_payout(i, p_price) - coalesce(f.family_cost, i.cost_amount, 0)
      into profit
      from app.items i
      left join app.v_financial_members m on m.id = i.id
      left join app.v_financial_families f on f.family_key = m.family_key
     where i.id = p_item;
    if profit is not null then
      suffix := '｜' || to_char(profit, 'FM999,999,990') || '円／' || to_char(round(profit * 100.0 / p_price, 1), 'FM99999990.0') || '%';
      message := left(p_message, 250 - length(suffix)) || suffix;
    end if;
  end if;
  created := app.record_sale_notice(p_key, p_item, message);
  if p_price between 1 and 999999999 then
    update app.sale_notices set sale_price = p_price where source_key = p_key and sale_price is null;
  end if;
  return created;
end
$$;
