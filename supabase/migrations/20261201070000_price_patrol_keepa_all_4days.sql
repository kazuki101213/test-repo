-- 2026-12-01 ユーザー指定：価格巡回を全部Keepaにして、4日に1回にする。
-- 実績あり・実績無しをまとめて、確認が古い順に返す（実績ありかどうかは巡回側で決まりを切り替える）。
create or replace function app.price_patrol_due_all(p_limit integer)
returns table(id uuid, asin text, list_price bigint, payout_estimate bigint, target_cost bigint, target_profit_rate smallint, has_sold_before boolean)
language sql stable security definer
set search_path to 'pg_catalog', 'app'
as $$
  select p.id, trim(p.asin)::text, p.list_price, p.payout_estimate, p.target_cost, p.target_profit_rate, p.has_sold_before
    from app.products p
    left join app.price_patrol_checks c on c.product_id = p.id
   where p.is_active and p.list_price > 0 and p.asin is not null
     and (c.checked_at is null or c.checked_at < now() - interval '4 days')
   order by c.checked_at nulls first, p.product_no, p.id
   limit greatest(1, least(coalesce(p_limit, 20), 60));
$$;
revoke all on function app.price_patrol_due_all(integer) from public, anon, authenticated;
grant execute on function app.price_patrol_due_all(integer) to service_role;

-- 手で呼ぶときの古い関数も4日にそろえる
create or replace function app.price_patrol_due(p_source text, p_limit integer)
returns table(id uuid, asin text, list_price bigint, payout_estimate bigint, target_cost bigint, target_profit_rate smallint)
language sql stable security definer
set search_path to 'pg_catalog', 'app'
as $$
  select p.id, trim(p.asin)::text, p.list_price, p.payout_estimate, p.target_cost, p.target_profit_rate
    from app.products p
    left join app.price_patrol_checks c on c.product_id = p.id
   where p.is_active and p.list_price > 0 and p.asin is not null
     and p.has_sold_before = (p_source = 'amazon')
     and (c.checked_at is null or c.checked_at < now() - interval '4 days')
   order by c.checked_at nulls first, p.product_no, p.id
   limit greatest(1, least(coalesce(p_limit, 20), 60));
$$;
