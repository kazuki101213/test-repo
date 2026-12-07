-- 2026-12-07 ユーザー指示：委託業務報酬の「このアカウントの精算を見られる人」を複数選べるようにする。
-- 長部（AA）は今までどおりすべて見られる。登録・変更は長部だけ。
alter table app.outsourced_amazon_accounts add column viewer_staff_ids uuid[] not null default '{}';
update app.outsourced_amazon_accounts set viewer_staff_ids = array[owner_staff_id] where owner_staff_id is not null;

-- 選べるのは担当者の表にいる人だけ（配列には外部キーを付けられないので、保存のときに確かめる）。
create function app.check_outsourced_viewers() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.viewer_staff_ids := coalesce((select array_agg(distinct v) from unnest(new.viewer_staff_ids) v where v is not null), '{}');
  if exists (select 1 from unnest(new.viewer_staff_ids) v where not exists (select 1 from app.staff s where s.id = v)) then
    raise exception '見られる人に、担当者にいない人が入っています。';
  end if;
  return new;
end $$;
create trigger check_outsourced_viewers before insert or update of viewer_staff_ids on app.outsourced_amazon_accounts
  for each row execute function app.check_outsourced_viewers();
revoke all on function app.check_outsourced_viewers() from public, anon, authenticated;

drop policy outsourced_amazon_accounts_read on app.outsourced_amazon_accounts;
create policy outsourced_amazon_accounts_read on app.outsourced_amazon_accounts for select to authenticated
  using (app.is_outsourced_manager() or app.current_staff_id() = any(viewer_staff_ids));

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
  if not found or not (app.is_outsourced_manager() or app.current_staff_id() = any(a.viewer_staff_ids)) then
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

alter table app.outsourced_amazon_accounts drop column owner_staff_id;
notify pgrst, 'reload schema';
