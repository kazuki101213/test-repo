-- 2026-12-18 ユーザー指示：仕入れリストの作業ラインを今ある判断で決める。
-- これまで仕入れ登録は作業ラインを判断せず、いつも「ブルーレイレコーダー」から始まっていた（ウォークマン・ICレコーダーでもそうなっていた）。
-- 決め方（Claude と Codex で話し合って決めた）：
--   商品リストで商品が決まった行は、その商品のサイズ区分で決める。ブ→ブルーレイ、モ→テレビ、小→その他（小物）。
--   作業ラインは納品担当者の請求単価（モニター単価・ブルーレイ単価・通常単価）に使われ、単価は箱の大きさと梱包の手間に対するものなので、Amazonのカテゴリよりサイズ区分を優先する。
--   商品が決まらない行は、題名がブルーレイレコーダー・プレーヤーなら（リモコン・電源ケーブル単品を除く）ブルーレイ。それ以外は空（未判定）のまま、人が選ぶ。
--   リモコン・電源ケーブルの単品は、これまでどおり管理アプリの仕入れ登録で「付属品」にする。

alter table app.marketplace_purchase_drafts add column if not exists work_stream app.work_stream;

create or replace function app.work_stream_for_shipping_category(p_category text)
returns app.work_stream language sql immutable set search_path to '' as $$
  select case p_category when 'ブ' then 'ブルーレイ'::app.work_stream when 'モ' then 'テレビ'::app.work_stream when '小' then 'その他'::app.work_stream end;
$$;

create or replace function app.purchase_draft_work_stream(p_product_id uuid, p_title text)
returns app.work_stream language sql stable security definer set search_path to '' as $$
  select case
    when p_product_id is not null then (select app.work_stream_for_shipping_category(p.shipping_category) from app.products p where p.id = p_product_id)
    when app.purchase_draft_is_recorder(null, p_title) then 'ブルーレイ'::app.work_stream
  end;
$$;

create or replace function app.set_purchase_draft_work_stream()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  new.work_stream := app.purchase_draft_work_stream(new.product_id, new.title);
  return new;
end;
$$;

drop trigger if exists marketplace_purchase_drafts_work_stream on app.marketplace_purchase_drafts;
create trigger marketplace_purchase_drafts_work_stream
  before insert or update of product_id, title on app.marketplace_purchase_drafts
  for each row execute function app.set_purchase_draft_work_stream();

-- 商品リストのサイズ区分を直したら、まだ仕入れリストにある行の作業ラインも直す。
create or replace function app.products_refresh_draft_work_stream()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  update app.marketplace_purchase_drafts d
     set work_stream = app.work_stream_for_shipping_category(new.shipping_category)
   where d.product_id = new.id and d.state = 'draft'
     and d.work_stream is distinct from app.work_stream_for_shipping_category(new.shipping_category);
  return null;
end;
$$;

drop trigger if exists products_refresh_draft_work_stream on app.products;
create trigger products_refresh_draft_work_stream
  after update of shipping_category on app.products
  for each row when (old.shipping_category is distinct from new.shipping_category)
  execute function app.products_refresh_draft_work_stream();

revoke all on function app.work_stream_for_shipping_category(text) from public;
revoke all on function app.purchase_draft_work_stream(uuid, text) from public;
revoke all on function app.set_purchase_draft_work_stream() from public;
revoke all on function app.products_refresh_draft_work_stream() from public;
grant execute on function app.work_stream_for_shipping_category(text) to authenticated, service_role;
grant execute on function app.purchase_draft_work_stream(uuid, text) to authenticated, service_role;

-- 今ある行にも入れる（列を足しただけでは空のため）。
update app.marketplace_purchase_drafts d
   set work_stream = app.purchase_draft_work_stream(d.product_id, d.title)
 where d.work_stream is distinct from app.purchase_draft_work_stream(d.product_id, d.title);
