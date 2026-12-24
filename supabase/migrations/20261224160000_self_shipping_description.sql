-- 2026-12-24：自己発送に切り替えた商品の説明文《配送》を、自己発送の文に直す（ユーザー指示「自己発送のやつは自己発送の文章に直して、全て直すようにルール化」）。
-- 出品するときは、納品アプリ（description.ts）がFBA以外の販売先で《配送》を「配送方法は出品ページをご確認ください。」にしている。
-- FBAで出品してから自己発送に切り替えた商品（2558・2607）は、FBAの文（Amazonの配送センターより配送…）のまま残っていた。
-- Amazon側の説明文（condition_note）は amazon-self-switch が直し、アプリ側の記録（在庫・出品受付の説明文）はこの関数で同じ文に直す。

create or replace function app.apply_self_shipping_description(p_item uuid, p_sku text)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  -- FBAの1文だけを置き換える（ほかの文・節には触らない）。
  v_self constant text := '●配送方法は出品ページをご確認ください。';
  v_fba constant text := '●Amazonの配送センターより配送される為、[^●《' || chr(10) || chr(13) || ']*';
  v_items integer;
  v_receipts integer;
begin
  if not exists (
    select 1 from app.items
     where id = p_item and sku = p_sku and sales_channel::text in ('自己発送1', '自己発送2')) then
    return 0;
  end if;
  update app.items
     set description = regexp_replace(description, v_fba, v_self)
   where id = p_item and description like '%●Amazonの配送センターより配送される為、%';
  get diagnostics v_items = row_count;
  update app.amazon_listing_submissions
     set description = regexp_replace(description, v_fba, v_self)
   where item_id = p_item and sales_channel::text in ('自己発送1', '自己発送2')
     and description like '%●Amazonの配送センターより配送される為、%';
  get diagnostics v_receipts = row_count;
  return v_items + v_receipts;
end
$function$;

revoke all on function app.apply_self_shipping_description(uuid, text) from public, anon, authenticated;
grant execute on function app.apply_self_shipping_description(uuid, text) to service_role;

create or replace function app.switch_item_to_self_shipping(p_item uuid, p_sku text, p_from text, p_to text)
returns boolean
language plpgsql
security definer
set search_path to ''
as $function$
begin
 if not ((p_from in ('FBA','FBA1') and p_to='自己発送1') or (p_from='FBA2' and p_to='自己発送2')) then
  raise exception '切り替え先の販売先が違います。' using errcode='22023';
 end if;
 if exists(select 1 from app.fba_inbound_items f where f.item_id=p_item and f.released_at is null) then
  raise exception 'FBA納品に入っています。先に納品から外してください。' using errcode='22023';
 end if;
 update app.items set sales_channel=p_to::app.sales_channel
 where id=p_item and sku=p_sku and status::text='商品登録前' and sales_channel::text=p_from;
 if not found then return false; end if;
 update app.amazon_listing_submissions set sales_channel=p_to::app.sales_channel
 where item_id=p_item and sales_channel::text=p_from and state in ('submitting','accepted','uncertain','verified');
 -- 2026-12-24：説明文《配送》も自己発送の文に（Amazon側は amazon-self-switch が直す）。
 perform app.apply_self_shipping_description(p_item, p_sku);
 return true;
end $function$;
