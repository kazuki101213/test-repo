-- Amazonペイメントの内訳の直し（2026-11-29 ユーザー指定）
-- 1. 銀行への振込に失敗した回のお金は、Amazonが次の振込に「調整（FailedDisbursement）」1行で足し戻す。
--    この1行を、失敗した回の内訳（商品ごと・担当者ごと）に置き換えて出す。担当者別の金額が正しくなる。
-- 2. SKU「123456789」は長部の商品（ユーザー指定）。決まった形でないSKUは Amazon2 だと石嶋になっていた。

create or replace function app.amazon_payout_owner_code(p_sku text, p_account_label text)
returns text
language sql
immutable
set search_path to ''
as $$
  select case
    when p_sku = '123456789' then 'AA' -- 2026-11-29 ユーザー指定：長部の商品
    when code = 'EE' then 'AA'
    when code ~ '^[A-Z]{2}$' then code
    when p_account_label = 'Amazon2' then 'OO'
    else 'AA'
  end
  from (select substring(split_part(coalesce(p_sku, ''), '-', 2) from 1 for 2) as code) c;
$$;

-- 1回の振込（支払いグループ）に入る取引。今までの read_amazon_payout_summary の中身をそのまま切り出した。
create or replace function app.amazon_payout_group_lines(p_account_key text, p_group_id text)
returns table (posted_at timestamptz, transaction_type text, description text, amount numeric, sku text, failed_disbursement boolean)
language sql
stable
set search_path to ''
as $$
  select t.posted_at, t.transaction_type, t.description, t.amount,
    coalesce(
      (select x->>'sku' from jsonb_array_elements(t.item_breakdowns) x where x->>'sku' is not null limit 1),
      (select x->>'sku' from app.amazon_payment_transactions o, jsonb_array_elements(o.item_breakdowns) x
        where t.order_id is not null and o.account_key = t.account_key and o.order_id = t.order_id
          and x->>'sku' is not null limit 1)
    ) as sku,
    t.transaction_type = 'Adjustment' and (coalesce(t.breakdowns::text, '') || coalesce(t.item_breakdowns::text, '')) like '%FailedDisbursement%' as failed_disbursement
  from app.amazon_payout_groups g
  left join lateral (
    select p.total from app.amazon_payout_groups p
    where p.account_key = g.account_key and p.group_end = g.group_start limit 1
  ) previous on true
  join app.amazon_payment_transactions t
    on t.account_key = g.account_key and t.status = 'RELEASED'
   and t.posted_at >= g.group_start and t.posted_at < g.group_end
  where g.account_key = p_account_key and g.group_id = p_group_id
    and coalesce(t.transaction_type, '') !~* '(transfer|disburse)'
    and coalesce(t.amount, 0) <> 0
    -- 前回の振込がマイナスだった分をカード等で精算した記録（DebtRecovery）は、今回の振込額に入らない。
    -- 同じ振込の中の料金をすぐ精算した DebtRecovery は、その料金と打ち消し合うので残す。
    and not (t.transaction_type = 'DebtRecovery' and coalesce(previous.total, 0) < 0 and t.amount = -previous.total);
$$;
revoke all on function app.amazon_payout_group_lines(text, text) from public, anon, authenticated;

create or replace function app.read_amazon_payout_summary()
returns jsonb
language plpgsql
stable
set search_path to ''
as $function$
begin
  if not coalesce(app.is_admin(), false) then
    raise exception '管理者でログインしてください。' using errcode = '42501';
  end if;
  return (
    with payouts as (
      select g.* from app.amazon_payout_groups g
      where g.processing_status = 'Closed' and g.group_start is not null and g.group_end is not null
        and g.group_end >= now() - interval '90 days'
      order by g.group_end desc limit 20
    ), own as (
      select g.account_key as group_account, g.group_id, g.account_label, l.*
      from payouts g cross join lateral app.amazon_payout_group_lines(g.account_key, g.group_id) l
    ), released as (
      -- 振込失敗の足し戻し（調整）で、同じ金額の失敗した回が見つかったものは、その回の内訳に置き換える。
      select o.group_account, o.group_id, o.account_label, o.posted_at, o.transaction_type, o.description, o.amount, o.sku,
        null::timestamptz as resent_from
      from own o
      where not (o.failed_disbursement and exists (select 1 from app.amazon_payout_groups f
        where f.account_key = o.group_account and f.fund_transfer_status = 'Failed' and f.total = o.amount and f.group_end <= o.posted_at))
      union all
      select o.group_account, o.group_id, o.account_label, fl.posted_at, fl.transaction_type, fl.description, fl.amount, fl.sku,
        f.group_end as resent_from
      from own o
      cross join lateral (
        select f.* from app.amazon_payout_groups f
        where f.account_key = o.group_account and f.fund_transfer_status = 'Failed' and f.total = o.amount and f.group_end <= o.posted_at
        order by f.group_end desc limit 1
      ) f
      cross join lateral app.amazon_payout_group_lines(f.account_key, f.group_id) fl
      where o.failed_disbursement
    ), lines as (
      select r.*, app.amazon_payout_owner_code(r.sku, r.account_label) as owner_code,
        (select coalesce(nullif(i.model_no, ''), i.title) from app.v_inventory_display i
          where i.sku = r.sku or (r.sku is not null and not i.is_accessory and i.lot_seq::text = split_part(r.sku, '-', 1))
          order by (i.sku = r.sku) desc, i.updated_at desc limit 1) as product,
        split_part(r.sku, '-', 1) as serial
      from released r
    )
    select jsonb_build_object(
      'owners', (select coalesce(jsonb_agg(jsonb_build_object('code', s.code, 'name', s.name) order by s.code), '[]'::jsonb) from app.staff s where s.code in ('AA', 'OO')),
      'payouts', coalesce((
        select jsonb_agg(jsonb_build_object(
          'account', g.account_label, 'group_id', g.group_id, 'fund_transfer_status', g.fund_transfer_status,
          'fund_transfer_date', g.fund_transfer_date, 'group_end', g.group_end, 'total', g.total,
          'line_total', coalesce((select sum(l.amount) from lines l where l.group_account = g.account_key and l.group_id = g.group_id), 0),
          'lines', coalesce((select jsonb_agg(jsonb_build_object('serial', l.serial, 'product', l.product, 'sku', l.sku, 'type', l.transaction_type,
              'description', l.description, 'owner_code', l.owner_code,
              'owner_name', (select s.name from app.staff s where s.code = l.owner_code and s.role in ('admin', 'purchaser') limit 1),
              'amount', l.amount, 'resent_from', l.resent_from) order by (l.resent_from is not null), (l.sku is null), l.serial, l.posted_at)
            from lines l where l.group_account = g.account_key and l.group_id = g.group_id), '[]'::jsonb)
        ) order by g.group_end desc) from payouts g), '[]'::jsonb)
    )
  );
end;
$function$;
