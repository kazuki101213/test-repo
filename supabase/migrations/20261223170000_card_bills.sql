-- 2026-12-23 ユーザー指示：PayPayカード・セゾン・アメックスの請求額をメールから取り込み、
-- ダッシュボード「Amazonペイメント」の表（着金期限ごとの振込額）に出す。
-- 各Gmailの Google Apps Script（tools/gmail-card-bills/Code.gs）がカード会社のメールを Edge関数 card-bill-mail に送る。
-- Edge関数は誰でも呼べるので、vault の card_bill_ingest_token と同じ合言葉が無いと受け付けない。

create table if not exists app.card_bills (
  id uuid primary key default gen_random_uuid(),
  card_group text not null check (card_group in ('セゾン', 'PayPayカード', 'アメックス')),
  card_name text not null check (char_length(card_name) between 1 and 80),
  withdrawal_date date not null,
  prepare_by date,
  amount integer check (amount between -100000000 and 100000000),
  source_id text not null unique check (char_length(source_id) between 1 and 200),
  account_label text,
  subject text,
  received_at timestamptz not null,
  created_at timestamptz not null default now()
);
-- 同じカード・同じ引き落とし日のメールが何通も来たら（予定→確定など）、新しいメールの額を使う（読むときに選ぶ）。
create index if not exists card_bills_card_date_idx on app.card_bills (card_name, withdrawal_date, received_at desc);
alter table app.card_bills enable row level security;
revoke all on app.card_bills from public, anon, authenticated;

-- 石嶋さんから長部さんへの振込（Amazon2の振込を送ってもらった分）。今は分かっている分を入れる。
create table if not exists app.owner_transfers (
  id uuid primary key default gen_random_uuid(),
  transfer_date date not null,
  amount integer not null check (amount > 0 and amount < 100000000),
  note text,
  created_at timestamptz not null default now(),
  unique (transfer_date, amount)
);
alter table app.owner_transfers enable row level security;
revoke all on app.owner_transfers from public, anon, authenticated;
-- 2026-12-23 ユーザーの銀行アプリの写真：12/2 イシジマ トシキ 143,804円（11/28のAmazonの振込 143,969円 − 振込手数料）
insert into app.owner_transfers (transfer_date, amount, note) values ('2026-12-02', 143804, '11/28申請のAmazonの振込分')
on conflict (transfer_date, amount) do nothing;

create or replace function app.record_card_bill(
  p_token text, p_source_id text, p_account_label text, p_card_group text, p_card_name text,
  p_withdrawal_date date, p_prepare_by date, p_amount integer, p_subject text, p_received_at timestamptz)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_secret text; v_id uuid;
begin
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'card_bill_ingest_token' limit 1;
  if v_secret is null or p_token is null or p_token <> v_secret then
    raise exception '合言葉が違います' using errcode = '42501';
  end if;
  -- 2026-12-23 Codexの指摘：Edge関数を通らずに呼ばれても、形の違うものは入れない
  if p_source_id is null or length(p_source_id) not between 1 and 200
     or p_card_group is null or p_card_group not in ('セゾン', 'PayPayカード', 'アメックス')
     or nullif(btrim(p_card_name), '') is null
     or p_amount is null or p_amount not between 0 and 99999999
     or p_withdrawal_date is null or p_withdrawal_date not between current_date - 120 and current_date + 120
     or (p_prepare_by is not null and p_prepare_by not between p_withdrawal_date - 20 and p_withdrawal_date)
     or p_received_at is null or p_received_at not between now() - interval '120 days' and now() + interval '1 day'
     or p_subject is null or length(p_subject) not between 1 and 300
     or (p_account_label is not null and length(p_account_label) > 40) then
    raise exception 'カードの請求の形が違います';
  end if;
  -- 合言葉が漏れても際限なく増えないように、直近1日で100件まで
  perform pg_advisory_xact_lock(hashtext('app.card_bills.new'));
  if not exists (select 1 from app.card_bills where source_id = p_source_id)
     and (select count(*) from app.card_bills where created_at > now() - interval '1 day') >= 100 then
    raise exception 'カードの請求が多すぎます';
  end if;
  insert into app.card_bills (card_group, card_name, withdrawal_date, prepare_by, amount, source_id, account_label, subject, received_at)
  values (p_card_group, left(btrim(p_card_name), 80), p_withdrawal_date, p_prepare_by, p_amount, p_source_id,
          left(nullif(btrim(p_account_label), ''), 40), left(p_subject, 300), p_received_at)
  on conflict (source_id) do nothing
  returning id into v_id;
  return v_id is not null;
end $$;
revoke all on function app.record_card_bill(text, text, text, text, text, date, date, integer, text, timestamptz) from public, anon, authenticated;
grant execute on function app.record_card_bill(text, text, text, text, text, date, date, integer, text, timestamptz) to service_role;

-- 管理者だけ：引き落とし日ごとの請求額（カード会社ごとに合計。同じカードは最新のメールの額）と、石嶋さんからの振込。
create or replace function app.read_card_payment_info()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not app.is_admin() then
    raise exception '管理者のみ確認できます' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'bills', coalesce((
      select jsonb_agg(jsonb_build_object('card', card_group, 'date', withdrawal_date, 'amount', total) order by withdrawal_date, card_group)
      from (
        select card_group, withdrawal_date, sum(amount)::bigint total
        from (
          select distinct on (card_name, withdrawal_date) card_group, card_name, withdrawal_date, amount
          from app.card_bills
          where withdrawal_date >= current_date - 90 and amount is not null
          order by card_name, withdrawal_date, received_at desc
        ) latest
        group by card_group, withdrawal_date
      ) t), '[]'::jsonb),
    'transfers', coalesce((
      select jsonb_agg(jsonb_build_object('date', transfer_date, 'amount', amount) order by transfer_date)
      from app.owner_transfers), '[]'::jsonb));
end $$;
revoke all on function app.read_card_payment_info() from public, anon;
grant execute on function app.read_card_payment_info() to authenticated;
