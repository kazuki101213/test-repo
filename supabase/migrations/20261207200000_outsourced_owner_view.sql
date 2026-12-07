-- 2026-12-07 ユーザー指示：委託業務報酬（アカウント外注の精算）は、長部（AA）はすべて見られて、
-- 各アカウントはその所有者（アカウント主の担当者）だけが見られるようにする。登録・変更は長部だけ。
-- 今までは管理者（長部・石嶋）なら誰でも見られた。

alter table app.outsourced_amazon_accounts add column owner_staff_id uuid references app.staff(id);

-- 長部（AA）かどうか。
create function app.is_outsourced_manager() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from app.profiles p join app.staff s on s.id = p.staff_id
                where p.user_id = auth.uid() and s.is_active and s.code = 'AA');
$$;
revoke all on function app.is_outsourced_manager() from public, anon;
grant execute on function app.is_outsourced_manager() to authenticated;

drop policy outsourced_amazon_accounts_admin on app.outsourced_amazon_accounts;
create policy outsourced_amazon_accounts_read on app.outsourced_amazon_accounts for select to authenticated
  using (app.is_outsourced_manager() or (owner_staff_id is not null and owner_staff_id = app.current_staff_id()));
create policy outsourced_amazon_accounts_insert on app.outsourced_amazon_accounts for insert to authenticated
  with check (app.is_outsourced_manager());
create policy outsourced_amazon_accounts_update on app.outsourced_amazon_accounts for update to authenticated
  using (app.is_outsourced_manager()) with check (app.is_outsourced_manager());

-- 精算の読み取り：長部か、そのアカウントの所有者だけ。振込の表は管理者しか読めない（RLS）ので、この関数の中だけで読む。
create or replace function app.read_outsourced_settlement(p_account uuid, p_month date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  a app.outsourced_amazon_accounts;
  v_from timestamptz; v_to timestamptz;
  v_total numeric; v_payouts jsonb;
begin
  if auth.uid() is null then
    raise exception 'ログインしてください。' using errcode = '42501';
  end if;
  if p_month is null or p_month <> date_trunc('month', p_month)::date then
    raise exception '月の指定が正しくありません。';
  end if;
  select * into a from app.outsourced_amazon_accounts where id = p_account;
  if not found or not (app.is_outsourced_manager() or (a.owner_staff_id is not null and a.owner_staff_id = app.current_staff_id())) then
    raise exception 'このアカウントの精算は見られません。' using errcode = '42501';
  end if;
  v_from := (p_month::timestamp) at time zone 'Asia/Tokyo';
  v_to := ((p_month + interval '1 month')::timestamp) at time zone 'Asia/Tokyo';
  select coalesce(jsonb_agg(jsonb_build_object(
           'group_id', g.group_id, 'trace_id', g.trace_id, 'group_start', g.group_start, 'group_end', g.group_end,
           'fund_transfer_date', g.fund_transfer_date, 'fund_transfer_status', g.fund_transfer_status, 'total', g.total,
           'counted', g.total > 0) order by g.fund_transfer_date, g.group_end), '[]'::jsonb),
         coalesce(sum(g.total) filter (where g.total > 0), 0)
    into v_payouts, v_total
    from app.amazon_payout_groups g
   where g.account_label = a.account_label
     and g.processing_status = 'Closed'
     and coalesce(g.fund_transfer_status, '') <> 'Failed'
     and g.fund_transfer_date >= v_from and g.fund_transfer_date < v_to;
  return jsonb_build_object(
    'account', to_jsonb(a), 'month', p_month,
    'closing_date', (p_month + interval '1 month' - interval '1 day')::date,
    'due_date', (p_month + interval '1 month' + interval '9 days')::date,
    'payouts', v_payouts, 'total', v_total,
    'tax', floor(v_total * 10 / 110), 'fee', a.monthly_fee, 'amount', v_total - a.monthly_fee);
end $$;
revoke all on function app.read_outsourced_settlement(uuid, date) from public, anon;
grant execute on function app.read_outsourced_settlement(uuid, date) to authenticated;

notify pgrst, 'reload schema';
