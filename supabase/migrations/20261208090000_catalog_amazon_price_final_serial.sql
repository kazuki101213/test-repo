-- 2026-12-08 ユーザー指示「商品リストのAmazon販売の価格は、通し番号のA系統やB系統がある商品は最終的なものだけを計算に含めて」。
-- 商品リストの「Amazon販売価格」（直近3件の平均）は app.product_sale_summaries で計算している。
-- 返品などで出し直した商品は「1095 → 1095a → 1095b」のように同じまとまり（fin_family_key）で末尾が変わる。
-- まとまりの中に後の商品（後継）があるものは、Amazonの平均・件数に含めない（最後の商品だけを数える）。
-- 後継の決め方は、お金の集計（v_financial_sale_sources）と同じ：
--   同じまとまりの販売対象の商品で、通し番号が違い、かつ（自分が末尾なしの元の番号）または（仕入日・作成日時・IDの順で自分より後）。
-- 販売履歴の件数（history_count）と販売履歴の小窓は今までどおり全部を出す。
do $migration$
declare
  definition text;
  marker text := 'from sales where app.sales_channel_family(sales_channel) in (''FBA'',''自己発送'') and sold_price is not null';
begin
  definition := pg_get_functiondef('app.product_sale_summaries(uuid[])'::regprocedure);
  if (length(definition) - length(replace(definition, marker, ''))) / length(marker) <> 1 then
    raise exception 'product_sale_summaries の差し込み位置が見つからないか、2か所以上あります';
  end if;
  definition := replace(definition, marker, marker || $add$
 and not exists (select 1 from app.items cur join app.items successor
   on successor.fin_is_sale_item and successor.fin_family_key = cur.fin_family_key and successor.fin_serial_key <> cur.fin_serial_key
  where cur.id = sales.id
    and (cur.fin_serial_key = cur.fin_family_key
      or row(coalesce(successor.purchased_at, successor.created_at::date), successor.created_at, successor.id)
       > row(coalesce(cur.purchased_at, cur.created_at::date), cur.created_at, cur.id)))$add$);
  execute definition;
end
$migration$;
