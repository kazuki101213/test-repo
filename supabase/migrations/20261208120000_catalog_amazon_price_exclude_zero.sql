-- 2026-12-08 ユーザー指示「売上が0の場合は、金額がおかしくなっちゃうので、売上が0の場合は除いてほしい」。
-- 商品リストの「Amazon販売価格」（直近3件の平均）と件数から、売上¥0の販売を外す。
-- ¥0の販売は、Amazonで紛失・補償になったものや、Amazonが止まった時に別販路で売り直した元の番号（売上0で計上）など、
-- 実際の売値ではないため。販売履歴の件数（history_count）と販売履歴の小窓は今までどおり全部を出す。
do $migration$
declare
  definition text;
  marker text := 'from sales where app.sales_channel_family(sales_channel) in (''FBA'',''自己発送'') and sold_price is not null';
begin
  definition := pg_get_functiondef('app.product_sale_summaries(uuid[])'::regprocedure);
  if (length(definition) - length(replace(definition, marker, ''))) / length(marker) <> 1 then
    raise exception 'product_sale_summaries の差し込み位置が見つからないか、2か所以上あります';
  end if;
  definition := replace(definition, marker, marker || ' and sold_price > 0');
  execute definition;
end
$migration$;
