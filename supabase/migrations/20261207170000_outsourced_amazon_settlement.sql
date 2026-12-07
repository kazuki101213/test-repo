-- 2026-12-07 ユーザー指示：アカウント外注（相手名義のAmazonアカウントを長部が運営）の月ごとの精算書類を、納品アプリの
-- 「請求書・領収書」→「委託業務報酬」で自動で作る。売上は長部のもの。アカウント主は Amazon の振込を代わりに受け取り、
-- 月の入金合計から利用料（月5,000円）を引いた額を長部に振り込む。
-- 決まり（ユーザー指定）：月末締め・翌月10日払い。振込に失敗した回は、Amazon が足し戻して実際に振り込んだ月に入れる。
-- 月の区切りは Amazon の振込日（fund_transfer_date）を日本時間で見る。振込失敗（Failed）の回は数えない（足し戻した回の金額に入る）。
-- 金額がマイナスの回（残高不足でカードに請求された回）は、アカウント主への入金ではないので合計に入れない（一覧には出す）。

-- 振込の追跡ID（銀行の明細に出る番号）と口座の末尾を保存する。
alter table app.amazon_payout_groups add column trace_id text check (trace_id is null or char_length(trace_id) <= 200);
alter table app.amazon_payout_groups add column account_tail text check (account_tail is null or char_length(account_tail) <= 20);
-- 取り込み直したときに Amazon の応答に追跡IDが無くても、前に保存した番号を消さない。
create function app.keep_amazon_payout_trace() returns trigger language plpgsql set search_path = '' as $$
begin
  new.trace_id := coalesce(nullif(btrim(new.trace_id), ''), old.trace_id);
  new.account_tail := coalesce(nullif(btrim(new.account_tail), ''), old.account_tail);
  return new;
end $$;
revoke all on function app.keep_amazon_payout_trace() from public, anon, authenticated;
create trigger amazon_payout_groups_keep_trace before update on app.amazon_payout_groups
  for each row execute function app.keep_amazon_payout_trace();

create table app.outsourced_amazon_accounts (
  id uuid primary key default gen_random_uuid(),
  account_label text not null unique check (char_length(btrim(account_label)) between 1 and 100),
  shop_name text not null default '' check (char_length(shop_name) <= 200),
  holder_name text not null default '' check (char_length(holder_name) <= 200),
  holder_postal text not null default '' check (char_length(holder_postal) <= 20),
  holder_address text not null default '' check (char_length(holder_address) <= 500),
  monthly_fee integer not null default 5000 check (monthly_fee between 0 and 1000000),
  self_name text not null default '' check (char_length(self_name) <= 200),
  self_postal text not null default '' check (char_length(self_postal) <= 20),
  self_address text not null default '' check (char_length(self_address) <= 500),
  bank_name text not null default '' check (char_length(bank_name) <= 200),
  bank_branch text not null default '' check (char_length(bank_branch) <= 200),
  bank_account_type text not null default '普通' check (char_length(bank_account_type) <= 20),
  bank_account_number text not null default '' check (char_length(bank_account_number) <= 40),
  bank_holder text not null default '' check (char_length(bank_holder) <= 200),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table app.outsourced_amazon_accounts enable row level security;
revoke all on app.outsourced_amazon_accounts from public, anon, authenticated;
grant select, insert, update on app.outsourced_amazon_accounts to authenticated;
create policy outsourced_amazon_accounts_admin on app.outsourced_amazon_accounts
  for all to authenticated using (app.is_admin()) with check (app.is_admin());

-- 月の精算（管理者だけ）。p_month はその月の1日。
create function app.read_outsourced_settlement(p_account uuid, p_month date)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  a app.outsourced_amazon_accounts;
  v_from timestamptz; v_to timestamptz;
  v_total numeric; v_payouts jsonb;
begin
  if not coalesce(app.is_admin(), false) then
    raise exception '管理者でログインしてください。' using errcode = '42501';
  end if;
  if p_month is null or p_month <> date_trunc('month', p_month)::date then
    raise exception '月の指定が正しくありません。';
  end if;
  select * into a from app.outsourced_amazon_accounts where id = p_account;
  if not found then raise exception '外注アカウントが見つかりません。'; end if;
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
