-- Amazonの支払い待ち（保留中）のFBA注文も、売れた時点で取引中にする（2026-11-29 ユーザー指示）。
-- 注文の取り込み（amazon-sale-notices）が PENDING のFBA注文も record_amazon_sale_page に渡すようにした。
-- 支払いされずにキャンセルになった注文は、ここで出品中に戻す。
-- ・戻すのは、その注文の「売れました」通知で取引中になったAmazonの商品だけ。販売済・返品・発送済み（自己発送）は戻さない。
-- ・キャンセルした通知は日別売上（通知の日で集計）から外す。
-- ・管理者に「キャンセルされました」の通知を出す。

alter table app.sale_notices add column if not exists cancelled_at timestamptz;

create or replace function app.record_amazon_cancelled_page(p_account text, p_lease uuid, p_rows jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  r record;
  notice app.sale_notices;
  item app.items;
  reverted boolean;
  label text;
  changed integer := 0;
begin
  perform 1 from app.amazon_sale_poll
  where account_id = p_account and lease_id = p_lease and lease_until > now() for update;
  if not found then raise exception 'Amazon order poll lease is not held'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) > 200 then
    raise exception 'Invalid cancelled orders page';
  end if;
  for r in select * from jsonb_to_recordset(p_rows) as x(order_id text, line_id text, sku text) loop
    if coalesce(r.order_id, '') !~ '^[0-9]{3}-[0-9]{7}-[0-9]{7}$' or length(coalesce(r.line_id, '')) not between 1 and 80 then
      continue;
    end if;
    update app.sale_notices n set cancelled_at = now()
    where n.source_key = jsonb_build_array(p_account, r.order_id, r.line_id)::text and n.cancelled_at is null
    returning n.* into notice;
    if notice.id is null then continue; end if;
    changed := changed + 1;
    reverted := false;
    item := null;
    if notice.item_id is not null then
      update app.items i set status = '出品中'
      where i.id = notice.item_id and i.status = '取引中'
        and i.sold_on is null and i.returned_on is null
        and i.sales_channel::text in ('FBA', 'FBA1', 'FBA2', '自己発送', '自己発送1', '自己発送2')
        and not (i.sales_channel::text like '自己発送%' and i.shipped_on is not null)
        -- 同じ商品に、キャンセルされていない別の注文の通知があれば戻さない。
        and not exists (select 1 from app.sale_notices o
          where o.item_id = i.id and o.id <> notice.id and o.cancelled_at is null)
      returning i.* into item;
      reverted := item.id is not null;
      if not reverted then select i.* into item from app.items i where i.id = notice.item_id; end if;
    end if;
    label := (case p_account when 'amazon-1' then 'Amazon1' else 'Amazon2' end);
    perform app.record_sale_notice(jsonb_build_array(p_account, r.order_id, r.line_id, 'cancelled')::text, null,
      left(concat(label, 'の注文がキャンセルされました｜【',
        coalesce(app.product_serial(item.sku, item.lot_seq), left(r.sku, 45)), '】', left(coalesce(item.title, ''), 80),
        case when reverted then '｜出品中に戻しました' when item.id is not null then '｜アプリの状態は変えていません' else '' end), 250));
  end loop;
  return changed;
end $$;
revoke all on function app.record_amazon_cancelled_page(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function app.record_amazon_cancelled_page(text, uuid, jsonb) to service_role;

-- 日別売上（通知の日で集計）から、キャンセルされた注文の通知を外す。
do $$
declare d text; old_text text := 'from app.sale_notices n where n.item_id is not null';
begin
  d := pg_get_functiondef('app.read_dashboard_daily_sales_by_notice(date,date)'::regprocedure);
  if position(old_text in d) = 0 then raise exception 'read_dashboard_daily_sales_by_notice has changed'; end if;
  d := replace(d, old_text, 'from app.sale_notices n where n.item_id is not null and n.cancelled_at is null');
  execute d;
end $$;
