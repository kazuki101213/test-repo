-- 2026-12-02 ユーザー指示「他の商品でも同じようなエラーが出ないように全部確認して」。
-- 出品したあと予定販売価格が変わり、価格合わせ（amazon-price-follow）がAmazonの価格も新しい価格に直した商品で、
-- 出品受付の記録（amazon_listing_submissions.price）だけが古いまま残り、出品画面が
-- 「確認対象の出品内容が変更されています」で止まっていた（2500・2514・2522・2535・2537・2538）。
-- 価格合わせが「Amazonの価格＝今の予定販売価格」を記録したときだけ、同じ商品・同じSKUの有効な出品受付の価格を合わせる。
-- 失敗（last_error あり）・価格なし・予定販売価格と違う値のときは何もしない。

create or replace function app.sync_listing_receipt_price_from_follow()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.price is null or new.last_error is not null then return new; end if;
  update app.amazon_listing_submissions s
     set price = new.price
    from app.items i
   where i.id = new.item_id
     and i.planned_price = new.price
     and s.item_id = new.item_id
     and s.sku = new.sku
     and s.state in ('submitting','accepted','uncertain','verified')
     and s.price is distinct from new.price;
  return new;
end
$$;

revoke all on function app.sync_listing_receipt_price_from_follow() from public, anon, authenticated;

create trigger amazon_price_follow_sync_listing_receipt
after insert or update of price, last_error on app.amazon_price_follow
for each row execute function app.sync_listing_receipt_price_from_follow();

-- 今ずれている受付を、価格合わせで確認済みの価格に合わせる（同じ条件）
update app.amazon_listing_submissions s
   set price = f.price
  from app.amazon_price_follow f
  join app.items i on i.id = f.item_id
 where f.item_id = s.item_id
   and f.sku = s.sku
   and f.price is not null and f.last_error is null
   and i.planned_price = f.price
   and s.state in ('submitting','accepted','uncertain','verified')
   and s.price is distinct from f.price;
