-- 2026-12-24：出品前の商品に「既定の販売アカウント」を欄へ入れる処理（20261224203000 の fill_planned_sales_account）をやめる。
-- 理由：既定のアカウントを先に欄へ入れると、あとで実際に別のアカウントで出品したときに欄が既定のまま残り、画面と実際の出品先がまたずれるため。
-- 販売アカウントの欄には、実際の出品のアカウントか、人が選んだアカウントだけを入れる。
drop trigger if exists zz_l_items_fill_planned_sales_account on app.items;
drop function if exists app.fill_planned_sales_account();

-- 上の処理で既定のアカウントが入った出品前の本体（2656・2618 の2件）を空に戻す（控えで空だった行、出品記録がない行だけ）。
update app.items i set sales_account_id=null
  from app.backup_20261224_screen_column_items b
 where b.id=i.id and b.sales_account_id is null and i.sales_account_id is not null
   and i.sold_on is null and i.status in ('受取前','検品中','商品登録前') and not i.is_accessory
   and i.sales_account_id=app.default_marketplace_seller_account(i.sales_channel)
   and not exists(select 1 from app.seller_listings l where l.item_id=i.id and l.account_id=i.sales_account_id)
   and not exists(select 1 from app.seller_operations o where o.item_id=i.id and o.account_id=i.sales_account_id);
