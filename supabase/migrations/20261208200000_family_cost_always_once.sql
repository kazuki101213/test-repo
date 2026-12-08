-- 2026-12-08 ユーザー指示「仕入れの値段が入ってないと利益額がおかしくなっちゃうから、全ての商品仕入れ値入れるようにして」
-- 「仕入れ値は何回も何回も引いちゃうと利益額がおかしくなっちゃうから、そこら辺の整理してちゃんとルール化して」
--
-- 仕入値のルール（通し番号ごと。41・41a・41aa…は同じ番号の流れ）
--   1. 番号全体の仕入値 = 元の行（41）の仕入値 + 付属品の仕入値。a・aa の行の仕入値は使わない（v_financial_families）。
--   2. 番号全体の仕入値は、その番号で一番最後に売れた行から、必ず1回だけ引く。
--      一番最後 = 売上日が一番新しい行。同じ日なら番号の長い行（41aa > 41a > 41）。登録日時では決めない。
--   3. あとで次の行（41aa など）が売れたら、仕入値はその行へ移る。前の行からは引かなくなる（2回引かない）。
--
-- 直したこと：
--   ・前は「最後の行」を登録日時で選び、売上日で選んだ行と食い違うと、どの行からも仕入値を引いていなかった（37件）。
--   ・返品のあと次の行がまだ売れていない番号は、仕入値を引くのを待っていた（18件）。今は売れている最後の行から引く。
create or replace view app.v_financial_sales with (security_invoker=true) as
 WITH events AS (
         SELECT s.id,
            s.sku,
            s.lot_seq,
            s.is_accessory,
            s.parent_item_id,
            s.title,
            s.marketplace,
            s.purchased_at,
            s.created_at,
            s.status,
            s.sold_on,
            s.sold_price,
            s.payout_amount,
            s.cost_amount,
            s.refund_amount,
            s.inventory_refund_amount,
            s.shipping_cost,
            s.other_cost,
            s.serial_key,
            s.family_key,
            s.is_sale_item,
            row_number() OVER (PARTITION BY s.family_key ORDER BY s.sold_on DESC, (length(s.serial_key)) DESC, s.serial_key DESC, s.created_at DESC, s.purchased_at DESC NULLS LAST, s.id DESC) AS family_sale_order
           FROM app.v_financial_sale_sources s
        ), costs AS (
         SELECT e_1.id,
            COALESCE(sum(a.refund_amount + a.inventory_refund_amount), 0::numeric)::bigint AS accessory_refunds,
            COALESCE(sum(a.shipping_cost), 0::numeric)::bigint AS accessory_shipping,
            COALESCE(sum(a.other_cost), 0::numeric)::bigint AS accessory_other
           FROM events e_1
             LEFT JOIN app.v_financial_members a ON NOT a.is_sale_item AND a.serial_key = e_1.serial_key AND (a.parent_item_id IS NULL OR a.parent_item_id = e_1.id)
          GROUP BY e_1.id
        )
 SELECT e.id,
    e.lot_seq,
    e.sku,
    e.is_accessory,
    e.title,
    e.marketplace,
    f.origin_purchased_at AS purchased_at,
    e.sold_on,
        CASE
            WHEN e.family_sale_order = 1 THEN f.family_cost
            ELSE 0::bigint
        END AS cost_amount,
    e.sold_price,
    e.payout_amount,
    e.refund_amount + e.inventory_refund_amount + c.accessory_refunds AS refund_amount,
    e.shipping_cost + c.accessory_shipping AS shipping_cost,
    e.other_cost + c.accessory_other AS other_cost,
    COALESCE(e.payout_amount, 0::bigint) + e.refund_amount + e.inventory_refund_amount + c.accessory_refunds -
        CASE
            WHEN e.family_sale_order = 1 THEN f.family_cost
            ELSE 0::bigint
        END - e.shipping_cost - c.accessory_shipping - e.other_cost - c.accessory_other AS profit,
    e.family_key,
    e.serial_key,
    f.family_cost,
    f.origin_item_id
   FROM events e
     JOIN app.v_financial_families f USING (family_key)
     JOIN costs c ON c.id = e.id;

-- ルールの確認：売れた行がある番号は、どれも「最後に売れた1行」だけが番号全体の仕入値を持ち、ほかの行は0円であること。
-- 仕入値が空（NULL）の番号も異常とする。崩れていたら反映を止める。
do $$
declare bad int;
begin
  with ordered as (
    select s.family_key, s.cost_amount, s.family_cost,
      row_number() over (partition by s.family_key order by s.sold_on desc, length(s.serial_key) desc, s.serial_key desc) as n
    from app.v_financial_sales s
  )
  select count(*) into bad from (
    select family_key from ordered
    group by family_key
    having bool_or(family_cost is null)
      or count(*) filter (where n=1 and cost_amount is not distinct from family_cost)<>1
      or count(*) filter (where n>1 and cost_amount<>0)>0
  ) x;
  if bad>0 then raise exception '仕入値を1回だけ引くルールが崩れている番号が % 件あります', bad; end if;
end $$;
