-- 2026-12-02 ユーザー指示（計測：v_financial_sales 0.33→0.13秒、在庫一覧（管理50件）約0.9→0.5秒、ダッシュボードの集計2〜2.5倍速）
-- ユーザー指示「ダッシュボード以外が原因で重くなるのも解決してほしい」。
-- 原因（本番で計測）：
--   ①お金の集計の元（v_financial_members）が、商品番号の読み取り（正規表現）を全商品（約3,600件）について
--     1回の読み込みの中で何度も計算し直していた。v_financial_sales 1回で約0.22秒、在庫一覧・ダッシュボードの集計が毎回これを使う。
--   ②販売の一覧（v_financial_sale_sources）の「後継の商品があるか」の確認が、全商品の一覧を1件ごとに頭から探していた。
-- 対策（結果は変えない。本番で管理者・仕入担当・納品担当の3人分、お金の一覧・在庫表示・在庫一覧・ダッシュボードの集計が前後で完全に一致することを確認）：
--   ①商品の行に、同じ関数で計算した商品番号（fin_serial_key）・まとまりの番号（fin_family_key）・販売対象か（fin_is_sale_item）を
--     自動計算の列として保存し、v_financial_members はそれを読むだけにする（関数はどれも IMMUTABLE なので値は同じ）。
--   ②後継の確認は索引（fin_family_key）で、同じまとまりの商品だけを見る。

alter table app.items
  add column if not exists fin_serial_key text generated always as (lower(app.product_serial(sku, lot_seq))) stored,
  add column if not exists fin_family_key text generated always as (app.financial_product_serial(sku, lot_seq)) stored,
  add column if not exists fin_is_sale_item boolean generated always as (not is_accessory or app.is_standalone_accessory_serial(sku, lot_seq)) stored;
create index if not exists items_fin_family_key on app.items (fin_family_key);
create index if not exists items_fin_serial_key on app.items (fin_serial_key);
analyze app.items;

create or replace view app.v_financial_members with (security_invoker = true) as
 select i.id, i.sku, i.lot_seq, i.is_accessory, i.parent_item_id, i.title, i.marketplace, i.purchased_at, i.created_at, i.status,
    i.sold_on, i.sold_price, i.payout_amount, i.cost_amount, i.refund_amount, i.inventory_refund_amount, i.shipping_cost, i.other_cost,
    i.fin_serial_key as serial_key,
    i.fin_family_key as family_key,
    i.fin_is_sale_item as is_sale_item
   from app.items i;

create or replace view app.v_financial_sale_sources with (security_invoker = true) as
 select m.id, m.sku, m.lot_seq, m.is_accessory, m.parent_item_id, m.title, m.marketplace, m.purchased_at, m.created_at,
    m.status, m.sold_on, m.sold_price, m.payout_amount, m.cost_amount, m.refund_amount, m.inventory_refund_amount,
    m.shipping_cost, m.other_cost, m.serial_key, m.family_key, m.is_sale_item
   from app.v_financial_members m
  where m.is_sale_item and m.sold_on is not null and not (not m.sold_price is distinct from 0 and not m.payout_amount is distinct from 0
    and m.refund_amount = 0 and m.inventory_refund_amount = 0 and m.shipping_cost = 0 and m.other_cost = 0
    and (exists (select 1 from app.v_financial_members successor
          where successor.is_sale_item and successor.family_key = m.family_key and successor.serial_key <> m.serial_key
            and (m.serial_key = m.family_key or ((row(coalesce(successor.purchased_at, successor.created_at::date), successor.created_at, successor.id)
                 > row(coalesce(m.purchased_at, m.created_at::date), m.created_at, m.id)))))));

-- 行全体を比べて「SKUの末尾だけが変わったか」を見ている2つのトリガー関数は、新しい列を比べる対象から外す。
-- （変更の直前（BEFORE）の時点では自動計算の列がまだ空なので、外さないと比べた結果が変わってしまう）
do $migration$
declare
  fn text;
  definition text;
  old_cmp text := $old$to_jsonb(new)-'sku'-'updated_at'-'profit'=to_jsonb(old)-'sku'-'updated_at'-'profit'$old$;
  new_cmp text := $new$to_jsonb(new)-'sku'-'updated_at'-'profit'-'fin_serial_key'-'fin_family_key'-'fin_is_sale_item'=to_jsonb(old)-'sku'-'updated_at'-'profit'-'fin_serial_key'-'fin_family_key'-'fin_is_sale_item'$new$;
begin
  foreach fn in array array['app.redirect_accessory_shared_edits()', 'app.sync_accessory_sale_date()'] loop
    definition := pg_get_functiondef(fn::regprocedure);
    if (length(definition) - length(replace(definition, old_cmp, ''))) / length(old_cmp) <> 1 then
      raise exception 'Unexpected definition: %', fn;
    end if;
    execute replace(definition, old_cmp, new_cmp);
  end loop;
end
$migration$;

-- 保存した列は、下の3つの関数で計算している。関数の中身を変えるときは、列を作り直す（値が古いまま残らないように）。
comment on function app.product_serial(text, integer) is '注意：app.items の fin_serial_key・fin_family_key（保存した自動計算の列）がこの関数で計算されている。中身を変えるときは列を作り直すこと。';
comment on function app.financial_product_serial(text, integer) is '注意：app.items の fin_family_key（保存した自動計算の列）がこの関数で計算されている。中身を変えるときは列を作り直すこと。';
comment on function app.is_standalone_accessory_serial(text, integer) is '注意：app.items の fin_is_sale_item（保存した自動計算の列）がこの関数で計算されている。中身を変えるときは列を作り直すこと。';
