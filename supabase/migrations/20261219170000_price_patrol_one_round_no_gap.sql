-- 2026-12-19 ユーザー指示：「今回の一回りだけ10%の制限を外して」。
--   売れた実績で決める新しい決まりに変えたあと、前の決まりの価格との差が10%を超える商品ほど古い価格のまま残るため。
--   全商品に印を付け、新しい決まりで1回確かめ終わった商品から印を消す。印が無い商品は今までどおり10%の制限。
create table if not exists app.price_patrol_gap_free (
  product_id uuid primary key references app.products(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table app.price_patrol_gap_free enable row level security;
revoke all on app.price_patrol_gap_free from public, anon, authenticated;

insert into app.price_patrol_gap_free (product_id)
select p.id
  from app.products p
  left join app.price_patrol_checks c on c.product_id = p.id
 where p.is_active and p.list_price > 0 and p.asin is not null
   and not (coalesce(c.detail->>'rule', '') like '%90日以内に売れた%'
            and c.outcome in ('値上げ', '値下げ', '同じ価格', '相場なし', '売れた実績3件未満（反映しない）'))
on conflict do nothing;

-- 返す列を1つ増やす（gap_free：今回だけ10%の制限を外す商品）。並び・対象は変えない。
drop function if exists app.price_patrol_due_all(integer);
create function app.price_patrol_due_all(p_limit integer)
returns table(id uuid, asin text, list_price bigint, payout_estimate bigint, target_cost bigint, target_profit_rate smallint,
  has_sold_before boolean, turnover text, gap_free boolean)
language sql stable security definer set search_path to 'pg_catalog', 'app'
as $function$
  select p.id, trim(p.asin)::text, p.list_price, p.payout_estimate, p.target_cost, p.target_profit_rate, p.has_sold_before, p.turnover::text,
         exists (select 1 from app.price_patrol_gap_free g where g.product_id = p.id)
    from app.products p
    left join app.price_patrol_checks c on c.product_id = p.id
   where p.is_active and p.list_price > 0 and p.asin is not null
     and (c.checked_at is null or c.checked_at < now() - interval '4 days')
   order by c.checked_at nulls first, p.product_no, p.id
   limit greatest(1, least(coalesce(p_limit, 20), 60));
$function$;
revoke all on function app.price_patrol_due_all(integer) from public, anon, authenticated;
grant execute on function app.price_patrol_due_all(integer) to service_role;

-- 確かめ終わったら印を消す。手数料の見積もり失敗・途中で値が変わったときは、次の回のために残す。
create or replace function app.price_patrol_record(p_product_id uuid, p_source text, p_market bigint, p_outcome text, p_detail jsonb, p_error text)
returns void
language sql security definer set search_path to 'pg_catalog', 'app'
as $function$
  insert into app.price_patrol_checks (product_id, source, checked_at, market_price, outcome, detail, error)
  values (p_product_id, p_source, now(), p_market, p_outcome, p_detail, p_error)
  on conflict (product_id) do update set source = excluded.source, checked_at = excluded.checked_at,
    market_price = excluded.market_price, outcome = excluded.outcome, detail = excluded.detail, error = excluded.error;
  delete from app.price_patrol_gap_free
   where product_id = p_product_id and p_source = 'keepa' and p_error is null
     and p_outcome in ('値上げ', '値下げ', '同じ価格', '相場なし', '売れた実績3件未満（反映しない）');
$function$;
