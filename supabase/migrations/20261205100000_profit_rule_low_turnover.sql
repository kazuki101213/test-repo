-- 2026-12-04 ユーザー指定：決まりの利益率（利益率が空欄の商品）を回転で分ける。
--   振込想定 1万円以下 23% ／ 5万円以下 20% ／ 5万円超は 低回転 20%・中回転/高回転（と回転未設定）17%。
-- 仕入れ目標金額 ＝ 振込想定金額 － 販売想定金額 × 利益率%（利益率は販売想定金額に対する割合。2026-11-29 から変わらない）。
-- 付属品・状態の通りの回転は、通りの回転が空欄なら商品の回転を使う（拡張機能の表示と同じ）。

create or replace function app.rule_profit_rate(p_payout bigint, p_turnover text)
returns integer
language sql immutable
set search_path = pg_catalog
as $$
  select case when p_payout <= 10000 then 23 when p_payout <= 50000 then 20
              when p_turnover = '低' then 20 else 17 end;
$$;

create or replace function app.rule_target_cost(p_price bigint, p_payout bigint, p_rate integer, p_turnover text)
returns bigint
language sql immutable
set search_path = pg_catalog, app
as $$
  select case when p_price is null or p_payout is null then null
    else greatest(0, p_payout - round(p_price * coalesce(p_rate, app.rule_profit_rate(p_payout, p_turnover)) / 100.0))::bigint end;
$$;

-- 回転を変えたとき：利益率が空欄で、仕入れ目標が前の回転の決まりどおり（1円の端数差まで）なら、新しい回転の決まりで計算し直す。
-- 同じ更新で仕入れ目標も変えたとき（手入力・アプリ側で計算済み）は、その値を残す。
create or replace function app.products_turnover_target()
returns trigger
language plpgsql
set search_path = pg_catalog, app
as $$
declare
  v_old bigint;
begin
  if new.turnover is distinct from old.turnover and new.target_profit_rate is null
     and new.target_cost is not distinct from old.target_cost and old.target_cost is not null
     and new.list_price is not distinct from old.list_price and new.payout_estimate is not distinct from old.payout_estimate then
    v_old := app.rule_target_cost(old.list_price, old.payout_estimate, old.target_profit_rate, old.turnover::text);
    if v_old is not null and abs(old.target_cost - v_old) <= 1 then
      new.target_cost := app.rule_target_cost(new.list_price, new.payout_estimate, null, new.turnover::text);
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists products_turnover_target on app.products;
create trigger products_turnover_target before update of turnover on app.products
for each row execute function app.products_turnover_target();

-- 商品の回転を変えたら、回転が空欄の通り（商品の回転を使う通り）も同じように計算し直す。
create or replace function app.products_turnover_options_target()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, app
as $$
begin
  if new.turnover is distinct from old.turnover then
    update app.product_options o
       set target_cost = app.rule_target_cost(o.list_price, o.payout_estimate, null, new.turnover::text)
     where o.product_id = new.id and o.turnover is null and o.target_profit_rate is null
       and o.target_cost is not null and o.list_price is not null and o.payout_estimate is not null
       and abs(o.target_cost - app.rule_target_cost(o.list_price, o.payout_estimate, null, old.turnover::text)) <= 1
       and o.target_cost is distinct from app.rule_target_cost(o.list_price, o.payout_estimate, null, new.turnover::text);
  end if;
  return null;
end;
$$;

drop trigger if exists products_turnover_options_target on app.products;
create trigger products_turnover_options_target after update of turnover on app.products
for each row execute function app.products_turnover_options_target();

create or replace function app.product_options_turnover_target()
returns trigger
language plpgsql
set search_path = pg_catalog, app
as $$
declare
  v_owner text;
  v_old bigint;
begin
  if new.turnover is distinct from old.turnover and new.target_profit_rate is null
     and new.target_cost is not distinct from old.target_cost and old.target_cost is not null
     and new.list_price is not distinct from old.list_price and new.payout_estimate is not distinct from old.payout_estimate then
    select p.turnover::text into v_owner from app.products p where p.id = new.product_id;
    v_old := app.rule_target_cost(old.list_price, old.payout_estimate, old.target_profit_rate, coalesce(old.turnover::text, v_owner));
    if v_old is not null and abs(old.target_cost - v_old) <= 1 then
      new.target_cost := app.rule_target_cost(new.list_price, new.payout_estimate, null, coalesce(new.turnover::text, v_owner));
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists product_options_turnover_target on app.product_options;
create trigger product_options_turnover_target before update of turnover on app.product_options
for each row execute function app.product_options_turnover_target();

revoke all on function app.rule_profit_rate(bigint, text) from public, anon;
revoke all on function app.rule_target_cost(bigint, bigint, integer, text) from public, anon;
grant execute on function app.rule_profit_rate(bigint, text) to authenticated, service_role;
grant execute on function app.rule_target_cost(bigint, bigint, integer, text) to authenticated, service_role;
revoke all on function app.products_turnover_target() from public, anon, authenticated;
revoke all on function app.products_turnover_options_target() from public, anon, authenticated;
revoke all on function app.product_options_turnover_target() from public, anon, authenticated;

-- 毎日の手数料照合・価格巡回にも回転を渡す（Edge Function が同じ決まりで仕入れ目標を計算するため）。
drop function if exists app.products_due_payout_check(integer);
create function app.products_due_payout_check(p_limit integer)
returns table (kind text, id uuid, asin text, list_price bigint, payout_estimate bigint, target_cost bigint, target_profit_rate smallint, turnover text)
language sql
stable
security definer
set search_path = pg_catalog, app
as $$
  select t.kind, t.id, t.asin, t.list_price, t.payout_estimate, t.target_cost, t.target_profit_rate, t.turnover
    from (
      select 'product'::text as kind, p.id, p.asin::text as asin, p.list_price, p.payout_estimate, p.target_cost,
             p.target_profit_rate, p.turnover::text as turnover, c.checked_at
        from app.products p
        left join app.product_payout_checks c on c.kind = 'product' and c.target_id = p.id
       where p.is_active and p.list_price > 0
      union all
      select 'option', o.id, p.asin::text, o.list_price, o.payout_estimate, o.target_cost, o.target_profit_rate,
             coalesce(o.turnover::text, p.turnover::text)::text, c.checked_at
        from app.product_options o
        join app.products p on p.id = o.product_id
        left join app.product_payout_checks c on c.kind = 'option' and c.target_id = o.id
       where o.is_active and p.is_active and o.list_price > 0
    ) t
   where t.checked_at is null or t.checked_at < now() - interval '20 hours'
   order by t.checked_at nulls first, t.id
   limit greatest(1, least(coalesce(p_limit, 25), 60));
$$;
revoke all on function app.products_due_payout_check(integer) from public, anon, authenticated;
grant execute on function app.products_due_payout_check(integer) to service_role;

drop function if exists app.price_patrol_due_all(integer);
create function app.price_patrol_due_all(p_limit integer)
returns table(id uuid, asin text, list_price bigint, payout_estimate bigint, target_cost bigint, target_profit_rate smallint, has_sold_before boolean, turnover text)
language sql stable security definer
set search_path to 'pg_catalog', 'app'
as $$
  select p.id, trim(p.asin)::text, p.list_price, p.payout_estimate, p.target_cost, p.target_profit_rate, p.has_sold_before, p.turnover::text
    from app.products p
    left join app.price_patrol_checks c on c.product_id = p.id
   where p.is_active and p.list_price > 0 and p.asin is not null
     and (c.checked_at is null or c.checked_at < now() - interval '4 days')
   order by c.checked_at nulls first, p.product_no, p.id
   limit greatest(1, least(coalesce(p_limit, 20), 60));
$$;
revoke all on function app.price_patrol_due_all(integer) from public, anon, authenticated;
grant execute on function app.price_patrol_due_all(integer) to service_role;

drop function if exists app.price_patrol_due(text, integer);
create function app.price_patrol_due(p_source text, p_limit integer)
returns table(id uuid, asin text, list_price bigint, payout_estimate bigint, target_cost bigint, target_profit_rate smallint, turnover text)
language sql stable security definer
set search_path to 'pg_catalog', 'app'
as $$
  select p.id, trim(p.asin)::text, p.list_price, p.payout_estimate, p.target_cost, p.target_profit_rate, p.turnover::text
    from app.products p
    left join app.price_patrol_checks c on c.product_id = p.id
   where p.is_active and p.list_price > 0 and p.asin is not null
     and p.has_sold_before = (p_source = 'amazon')
     and (c.checked_at is null or c.checked_at < now() - interval '4 days')
   order by c.checked_at nulls first, p.product_no, p.id
   limit greatest(1, least(coalesce(p_limit, 20), 60));
$$;
revoke all on function app.price_patrol_due(text, integer) from public, anon, authenticated;
grant execute on function app.price_patrol_due(text, integer) to service_role;

-- 今ある商品も直す：利益率が空欄・振込想定5万円超・低回転で、仕入れ目標が前の決まり（17%）どおりのもの。
-- 手で入れた仕入れ目標（決まりと2円以上違う）は残す。
update app.products p
   set target_cost = app.rule_target_cost(p.list_price, p.payout_estimate, null, p.turnover::text)
 where p.target_profit_rate is null and p.payout_estimate > 50000 and p.turnover::text = '低'
   and p.list_price is not null and p.target_cost is not null
   and abs(p.target_cost - greatest(0, p.payout_estimate - round(p.list_price * 17 / 100.0))) <= 1
   and p.target_cost is distinct from app.rule_target_cost(p.list_price, p.payout_estimate, null, p.turnover::text);

update app.product_options o
   set target_cost = app.rule_target_cost(o.list_price, o.payout_estimate, null, coalesce(o.turnover::text, p.turnover::text))
  from app.products p
 where p.id = o.product_id and o.target_profit_rate is null and o.payout_estimate > 50000
   and coalesce(o.turnover::text, p.turnover::text) = '低'
   and o.list_price is not null and o.target_cost is not null
   and abs(o.target_cost - greatest(0, o.payout_estimate - round(o.list_price * 17 / 100.0))) <= 1
   and o.target_cost is distinct from app.rule_target_cost(o.list_price, o.payout_estimate, null, coalesce(o.turnover::text, p.turnover::text));
