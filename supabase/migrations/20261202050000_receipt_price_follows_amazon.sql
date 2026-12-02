-- 2026-12-02 ユーザー指示「他の商品でも同じようなエラーが出ないように全部確認して」。
-- 出品したあと予定販売価格が変わり、価格合わせ（amazon-price-follow）がAmazonの価格も新しい価格に直した商品で、
-- 出品受付の価格（amazon_listing_submissions.price＝Amazonへ最初に送った価格）と今の予定販売価格が合わず、
-- 出品画面が「確認対象の出品内容が変更されています」で止まっていた（2500・2514・2522・2535・2537・2538）。
-- 受付の元の価格は残し（Codex検証の指摘）、価格合わせでAmazonに反映した価格を別の欄 followed_price に記録する。
-- 照合（出品の確認・出品完了）は followed_price があればそれを使う。
-- 記録するのは：価格合わせが失敗なしで価格を記録し、その価格が今の予定販売価格と同じで、価格が変わったとき（または初回）だけ。
-- 対象は、その商品・同じSKUのいちばん新しい有効な受付1件だけ。
-- 注意：価格合わせは Amazon が変更を受け付けた時点で記録する（読み直しが未確認のこともある）。出品の確認側は毎回
-- Amazonの出品を読み直し、送信価格が今の予定販売価格と同じかを照合するので、Amazonの実際の価格とずれていれば進まない。

alter table app.amazon_listing_submissions
  add column if not exists followed_price bigint check (followed_price > 0),
  add column if not exists followed_at timestamptz;

create or replace function app.sync_listing_receipt_price_from_follow()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.price is null or new.last_error is not null then return new; end if;
  if tg_op = 'UPDATE' and new.price is not distinct from old.price and new.sku is not distinct from old.sku then return new; end if;
  update app.amazon_listing_submissions s
     set followed_price = new.price, followed_at = now()
   where s.request_id = (
           select r.request_id from app.amazon_listing_submissions r
            where r.item_id = new.item_id and r.sku = new.sku
              and r.state in ('submitting','accepted','uncertain','verified')
            order by r.created_at desc limit 1)
     and exists (select 1 from app.items i where i.id = new.item_id and i.planned_price = new.price)
     and (s.followed_price is distinct from new.price);
  return new;
end
$$;

revoke all on function app.sync_listing_receipt_price_from_follow() from public, anon, authenticated;

create trigger amazon_price_follow_sync_listing_receipt
after insert or update of price, last_error, sku on app.amazon_price_follow
for each row execute function app.sync_listing_receipt_price_from_follow();

-- 出品完了の照合：受付の元の価格の代わりに、価格合わせで反映した価格があればそれで照合する
do $$
declare original text; patched text;
begin
  select pg_get_functiondef('app.perform_inventory_action(uuid,text,app.item_status,text,uuid)'::regprocedure) into original;
  if position('s.price=i.planned_price' in original) = 0 then raise exception '出品完了の価格照合が見つかりません'; end if;
  patched := replace(original, 's.price=i.planned_price', 'coalesce(s.followed_price,s.price)=i.planned_price');
  execute patched;
end $$;

-- 今ずれている受付：価格合わせで確認済みの価格が今の予定販売価格と同じなら、いちばん新しい有効な受付に記録する
update app.amazon_listing_submissions s
   set followed_price = f.price, followed_at = f.checked_at
  from app.amazon_price_follow f
  join app.items i on i.id = f.item_id
 where s.request_id = (
         select r.request_id from app.amazon_listing_submissions r
          where r.item_id = f.item_id and r.sku = f.sku
            and r.state in ('submitting','accepted','uncertain','verified')
          order by r.created_at desc limit 1)
   and f.price is not null and f.last_error is null
   and i.planned_price = f.price
   and s.price is distinct from f.price;
