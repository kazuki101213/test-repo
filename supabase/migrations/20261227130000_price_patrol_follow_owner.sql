-- 2026-12-27 ユーザー指示：「同じ商品だった場合は、長部一輝分を巡回して、石嶋俊紀はそれを見習う形で」。
--   同じASINが両方の商品リストにあるとき、価格巡回はアプリの持ち主（長部）の商品だけを確かめ、もう1人の商品はその結果に合わせる。
--   （別々の日に別々に計算していたため、同じ商品でも金額がずれていた。Keepaのトークンも2回分使っていた）
--   もう1人の商品リストにしか無い商品は、今までどおり自分で巡回する。
-- Edge Function（price-patrol）は変えない。巡回の順番（price_patrol_due_all）と、確かめ終わりの記録（price_patrol_record）だけで動く。

-- 持ち主の商品に合わせる。販売想定・振込想定は同じ値、仕入れ目標は商品ごとの利益率・回転で計算し、手で入れた仕入れ目標は残す。
-- 持ち主の価格が変わらなかったとき（10%超・相場なしなど）も、持ち主の今の価格に合わせる。返り値は価格を変えた件数。
create or replace function app.price_patrol_follow(p_product_id uuid)
returns integer
language plpgsql security definer set search_path to 'pg_catalog', 'app'
as $function$
declare v_lead app.products; v_check app.price_patrol_checks; v_row app.products; v_target bigint; v_count integer := 0; v_error text;
begin
  select * into v_lead from app.products
   where id = p_product_id and owner_staff_id = app.owner_staff_id() and is_active and list_price > 0 and asin is not null;
  if not found then return 0; end if;
  select * into v_check from app.price_patrol_checks where product_id = v_lead.id;
  if not found then return 0; end if;
  for v_row in select * from app.products
     where asin = v_lead.asin and id <> v_lead.id and is_active and list_price > 0 order by id for update
  loop
    v_error := null;
    if v_lead.payout_estimate is not null
       and (v_row.list_price, v_row.payout_estimate) is distinct from (v_lead.list_price, v_lead.payout_estimate) then
      -- logic.ts の nextTarget と同じ：今の値が決まりどおり（1円の差まで）なら計算し直し、手で入れた値は残す。
      v_target := case
        when v_row.target_cost is not null and v_row.payout_estimate is not null
         and abs(v_row.target_cost - app.rule_target_cost(v_row.list_price, v_row.payout_estimate, v_row.target_profit_rate, v_row.turnover::text)) > 1
        then v_row.target_cost
        else app.rule_target_cost(v_lead.list_price, v_lead.payout_estimate, v_row.target_profit_rate, v_row.turnover::text) end;
      -- 1件の失敗で巡回の記録を止めない（記録が残らないと、同じ商品を何度も巡回してしまう）。
      begin
        update app.products set list_price = v_lead.list_price, payout_estimate = v_lead.payout_estimate, target_cost = v_target where id = v_row.id;
        insert into app.price_patrol_changes (product_id, asin, source, old_price, new_price, old_payout, new_payout, old_target, new_target, detail)
        values (v_row.id, btrim(v_row.asin::text), v_check.source, v_row.list_price, v_lead.list_price, v_row.payout_estimate, v_lead.payout_estimate,
          v_row.target_cost, v_target, jsonb_build_object('followed', v_lead.id));
        delete from app.product_payout_checks where kind = 'product' and target_id = v_row.id;
        v_count := v_count + 1;
      exception when others then
        v_error := left('持ち主の商品に合わせられませんでした：' || sqlerrm, 500);
      end;
    end if;
    insert into app.price_patrol_checks (product_id, source, checked_at, market_price, outcome, detail, error)
    values (v_row.id, v_check.source, v_check.checked_at, v_check.market_price, v_check.outcome,
      coalesce(v_check.detail, '{}'::jsonb) || jsonb_build_object('followed', v_lead.id), coalesce(v_error, v_check.error))
    on conflict (product_id) do update set source = excluded.source, checked_at = excluded.checked_at,
      market_price = excluded.market_price, outcome = excluded.outcome, detail = excluded.detail, error = excluded.error;
    delete from app.price_patrol_gap_free where product_id = v_row.id;
  end loop;
  return v_count;
end;
$function$;
revoke all on function app.price_patrol_follow(uuid) from public, anon, authenticated;
grant execute on function app.price_patrol_follow(uuid) to service_role;

-- 確かめ終わりの記録。中身は今までと同じで、最後に、同じASINのもう1人の商品を合わせる。
create or replace function app.price_patrol_record(p_product_id uuid, p_source text, p_market bigint, p_outcome text, p_detail jsonb, p_error text)
returns void
language plpgsql security definer set search_path to 'pg_catalog', 'app'
as $function$
begin
  insert into app.price_patrol_checks (product_id, source, checked_at, market_price, outcome, detail, error)
  values (p_product_id, p_source, now(), p_market, p_outcome, p_detail, p_error)
  on conflict (product_id) do update set source = excluded.source, checked_at = excluded.checked_at,
    market_price = excluded.market_price, outcome = excluded.outcome, detail = excluded.detail, error = excluded.error;
  delete from app.price_patrol_gap_free
   where product_id = p_product_id and p_source = 'keepa' and p_error is null
     and p_outcome in ('値上げ', '値下げ', '同じ価格', '相場なし', '売れた実績3件未満（反映しない）');
  perform app.price_patrol_follow(p_product_id);
end;
$function$;
revoke all on function app.price_patrol_record(uuid, text, bigint, text, jsonb, text) from public, anon, authenticated;
grant execute on function app.price_patrol_record(uuid, text, bigint, text, jsonb, text) to service_role;

-- 巡回の順番。今までとの違いは2つ：
--   ・持ち主の商品リストに同じASINがある商品は出さない（持ち主の商品を確かめたときに合わせる）
--   ・もう1人が後から同じASINを登録したとき（まだ一度も合わせていない）は、持ち主の商品を先に確かめて、すぐ合わせる
create or replace function app.price_patrol_due_all(p_limit integer)
returns table(id uuid, asin text, list_price bigint, payout_estimate bigint, target_cost bigint, target_profit_rate smallint,
  has_sold_before boolean, turnover text, gap_free boolean)
language sql stable security definer set search_path to 'pg_catalog', 'app'
as $function$
  with lead as (select app.owner_staff_id() as staff_id), due as (
    select p.*, c.checked_at,
           p.owner_staff_id is not distinct from lead.staff_id and exists (
             select 1 from app.products f
              where f.asin = p.asin and f.id <> p.id and f.is_active and f.list_price > 0
                and not exists (select 1 from app.price_patrol_checks fc where fc.product_id = f.id)) as waiting
      from app.products p
     cross join lead
      left join app.price_patrol_checks c on c.product_id = p.id
     where p.is_active and p.list_price > 0 and p.asin is not null
       and (p.owner_staff_id is not distinct from lead.staff_id or not exists (
         select 1 from app.products o
          where o.asin = p.asin and o.id <> p.id and o.owner_staff_id = lead.staff_id and o.is_active and o.list_price > 0)))
  select d.id, trim(d.asin)::text, d.list_price, d.payout_estimate, d.target_cost, d.target_profit_rate, d.has_sold_before, d.turnover::text,
         exists (select 1 from app.price_patrol_gap_free g where g.product_id = d.id)
    from due d
   where d.waiting or d.checked_at is null or d.checked_at < now() - interval '4 days'
   order by case when d.waiting then null else d.checked_at end nulls first, d.product_no, d.id
   limit greatest(1, least(coalesce(p_limit, 20), 60));
$function$;
revoke all on function app.price_patrol_due_all(integer) from public, anon, authenticated;
grant execute on function app.price_patrol_due_all(integer) to service_role;
