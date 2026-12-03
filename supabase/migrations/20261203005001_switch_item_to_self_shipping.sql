-- 2026-12-03：FBAに送れない商品（危険物など）を、出品前に自己発送へ切り替える。
-- Amazonの出品を自己発送に変えたあと、在庫の販売先と出品受付の販売先を同時に変える（受付の照合が続けて使えるように）。
create or replace function app.switch_item_to_self_shipping(p_item uuid,p_sku text,p_from text,p_to text)
returns boolean language plpgsql set search_path='' as $$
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
 return true;
end $$;
revoke all on function app.switch_item_to_self_shipping(uuid,text,text,text) from public,anon,authenticated;
grant execute on function app.switch_item_to_self_shipping(uuid,text,text,text) to service_role;
