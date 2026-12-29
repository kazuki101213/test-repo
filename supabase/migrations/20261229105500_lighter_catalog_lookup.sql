-- 2026-12-29 ユーザー指示「ほかにもデータ量とか通信量とか少なくできるとこ少なくして」。
-- 重い画面の計算を軽くする。決め方と結果は変えない（本番の全3,857件・各画面の結果が、直す前と一致することを確かめた）。

-- 1) 在庫の品物を、同じASINの商品のうちどれにつなぐかを決める関数。
--    ASINの列は character なので、text と比べると索引が使えず、1件ごとに商品リスト全部を読んでいた → 型を合わせる。
--    SQLの関数は呼ぶたびに計画し直すので、plpgsql にして計画を使い回す。
--    動作不良のタスク 3.4秒→0.4秒、ダッシュボードの仕入れ見込み 3.0秒→0.5秒、配送のタスク 2.5秒→0.8秒。
create or replace function app.owner_staff_id()
returns uuid language plpgsql stable security definer set search_path to '' as $$
begin
  return (select s.id from app.staff s where s.is_owner limit 1);
end $$;

create or replace function app.catalog_owner_for_staff(p_staff uuid)
returns uuid language plpgsql stable security definer set search_path to '' as $$
declare v_id uuid;
begin
  select s.id into v_id from app.staff s where s.id = p_staff and s.role = 'admin' and s.is_active;
  return coalesce(v_id, app.owner_staff_id());
end $$;

create or replace function app.catalog_product_for_item(p_item uuid, p_asin text)
returns uuid language plpgsql stable security definer set search_path to '' as $$
declare v_owner uuid; v_id uuid;
begin
  v_owner := app.catalog_owner_for_staff((select i.purchaser_id from app.items i where i.id = p_item));
  select p.id into v_id from app.products p
   where p.asin = nullif(btrim(p_asin), '')::bpchar
   order by (p.owner_staff_id = v_owner) desc, p.is_active desc, p.created_at, p.id
   limit 1;
  return v_id;
end $$;

-- 2) Amazonの振込：明細の行ごとに在庫の一覧を計算し直していた → 一覧は1回だけ計算して使い回す。
do $migration$
declare d text; nd text;
begin
  d := pg_get_functiondef('app.read_amazon_payout_summary()'::regprocedure);
  nd := replace(d, E'    with payouts as (\n',
    E'    with inventory as materialized (\n      select v.sku, v.is_accessory, v.lot_seq, v.updated_at, v.model_no, v.title from app.v_inventory_display v\n    ), payouts as (\n');
  nd := replace(nd, 'from app.v_inventory_display i', 'from inventory i');
  if position('inventory as materialized' in nd) = 0 or position('from inventory i' in nd) = 0 then
    raise exception 'read_amazon_payout_summary の置き換え箇所が見つかりません';
  end if;
  execute nd;
end $migration$;
