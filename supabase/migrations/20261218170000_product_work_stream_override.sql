-- 2026-12-18 ユーザー指示：サイズ区分と種類が食い違う商品は、商品ごとに作業ラインを決める。
-- UBK90・DBP-S600・DBP-S500 はブルーレイ、16MQ70 はモニター・テレビ、チューナー（TU-BUHD100・TT-4K100）はブルーレイ。
-- サイズ区分（送料・箱の大きさ）は変えず、商品リストに「作業ライン」の指定を持たせ、あればサイズ区分より優先する。

alter table app.products add column if not exists work_stream app.work_stream;
comment on column app.products.work_stream is '作業ラインの指定（空ならサイズ区分で決める：ブ→ブルーレイ、モ→テレビ、小→その他）';

create or replace function app.purchase_draft_work_stream(p_product_id uuid, p_title text)
returns app.work_stream language sql stable security definer set search_path to '' as $$
  select case
    when p_product_id is not null then (select coalesce(p.work_stream, app.work_stream_for_shipping_category(p.shipping_category)) from app.products p where p.id = p_product_id)
    when app.purchase_draft_is_recorder(null, p_title) then 'ブルーレイ'::app.work_stream
  end;
$$;

create or replace function app.products_refresh_draft_work_stream()
returns trigger language plpgsql security definer set search_path to '' as $$
declare v app.work_stream := coalesce(new.work_stream, app.work_stream_for_shipping_category(new.shipping_category));
begin
  update app.marketplace_purchase_drafts d
     set work_stream = v
   where d.product_id = new.id and d.state = 'draft'
     and d.work_stream is distinct from v;
  return null;
end;
$$;

drop trigger if exists products_refresh_draft_work_stream on app.products;
create trigger products_refresh_draft_work_stream
  after update of shipping_category, work_stream on app.products
  for each row when (old.shipping_category is distinct from new.shipping_category or old.work_stream is distinct from new.work_stream)
  execute function app.products_refresh_draft_work_stream();

revoke all on function app.purchase_draft_work_stream(uuid, text) from public;
revoke all on function app.products_refresh_draft_work_stream() from public;
grant execute on function app.purchase_draft_work_stream(uuid, text) to authenticated, service_role;

update app.products set work_stream = 'ブルーレイ' where asin in ('B07C1VLDGQ','B016OJTMFE','B07PP1HQX4','B07JJH1449','B07JK4SXJW') and work_stream is distinct from 'ブルーレイ';
update app.products set work_stream = 'テレビ' where asin = 'B09XMG7W2Z' and work_stream is distinct from 'テレビ';
