-- 2026-12-29 ユーザー指示：11月と12月に売れた分は返品期間が1月31日までなので、それまでは出品を消さない。
-- Amazon.co.jpは、毎年11月1日〜12月31日に購入された商品の返品を翌年1月31日まで受け付ける（FBA・自己発送とも）。
-- この期間に売れた商品は、翌年2月1日になるまで削除の対象に入れない。ほかの月は今までどおり30日。
create or replace function app.amazon_return_window_closed(p_sold_on date, p_today date default (now() at time zone 'Asia/Tokyo')::date)
returns boolean language sql stable set search_path = '' as $$
  select case when extract(month from p_sold_on) in (11, 12)
    then p_today >= make_date(extract(year from p_sold_on)::integer + 1, 2, 1)
    else p_today >= p_sold_on + 30 end;
$$;
revoke all on function app.amazon_return_window_closed(date, date) from public, anon, authenticated;
grant execute on function app.amazon_return_window_closed(date, date) to service_role;

create or replace function app.amazon_listing_cleanup_candidates(p_limit integer default 100)
returns table(item_id uuid, sku text, asin text, sold_on date, fulfillment text)
language sql stable security definer set search_path = '' as $$
  with cutoff as (
    select (now() at time zone 'Asia/Tokyo')::date - s.wait_days as day from app.amazon_listing_cleanup_settings s
  ), sold as (
    select i.id, i.lot_seq, i.sku, btrim(i.asin::text) as asin, i.sold_on,
      case i.sales_channel::text when 'FBA2' then 'fba' else 'self' end as fulfillment
    from app.items i, cutoff c
    where i.status::text = '販売済' and i.sales_channel::text in ('FBA2','自己発送2') and i.sold_on <= c.day
      and app.amazon_return_window_closed(i.sold_on)
      and btrim(i.asin::text) ~ '^[A-Z0-9]{10}$'
      and (not i.is_accessory or app.is_standalone_accessory_serial(i.sku, i.lot_seq))
      and exists (select 1 from app.amazon_sale_matches m where m.item_id = i.id)
      and not exists (
        select 1 from app.items o where o.lot_seq = i.lot_seq
          and (o.status::text <> '販売済' or o.sold_on is null or o.sold_on > c.day
            or not app.amazon_return_window_closed(o.sold_on)))
      -- 返金・返品が分かっているのに、戻った商品がまだアプリに無い
      and not (
        (coalesce(i.amazon_refund_amount, 0) <> 0 or i.returned_on is not null or i.amazon_returned_on is not null
          or exists (select 1 from app.amazon_fba_customer_returns r where r.source_item_id = i.id))
        and not exists (select 1 from app.amazon_fba_customer_returns r where r.source_item_id = i.id and r.item_id is not null))
      and not exists (select 1 from app.amazon_fba_customer_returns r where r.source_item_id = i.id and r.item_id is null)
  ), skus as (
    select s.id, s.sku from sold s where nullif(btrim(s.sku), '') is not null
    union
    select s.id, a.sku from sold s join app.item_sku_aliases a on a.item_id = s.id
    union
    select s.id, m.sku from sold s join app.amazon_sale_matches m on m.item_id = s.id where nullif(btrim(m.sku), '') is not null
  )
  select s.id, k.sku, s.asin, s.sold_on, s.fulfillment
  from skus k join sold s on s.id = k.id
  left join app.amazon_listing_cleanups d on d.account_id = 'amazon-2' and d.sku = k.sku
  where not exists (select 1 from app.items o where o.sku = k.sku and o.id <> s.id)
    and not exists (select 1 from app.item_sku_aliases a where a.sku = k.sku and a.item_id <> s.id)
    and not exists (select 1 from app.amazon_sale_matches m where m.sku = k.sku and m.item_id <> s.id)
    and not exists (
      select 1 from app.amazon_fba_customer_returns r where r.source_sku = k.sku and r.item_id is null)
    and (d.sku is null or d.state = 'requested' or (d.state = 'skipped' and d.checked_at < now() - interval '20 hours'))
  order by (d.sku is not null), s.sold_on, k.sku
  limit greatest(1, least(coalesce(p_limit, 100), 200));
$$;
revoke all on function app.amazon_listing_cleanup_candidates(integer) from public, anon, authenticated;
grant execute on function app.amazon_listing_cleanup_candidates(integer) to service_role;
