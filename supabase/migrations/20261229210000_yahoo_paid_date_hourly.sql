-- 2026-12-29 ユーザー指示「1時間おきにやってくださいね」（ヤフオクの支払い日。「スマホで支払ったとき、それだと読み取れないから」）：
-- 拡張機能「フリマ取引サポート」が1時間おきに、支払い日がまだ「—」のヤフオクだけ取引ナビの履歴を読み、支払い完了の日を入れる。
-- ・読むのは仕入れリスト（state='draft'）で購入日が空のヤフオクだけ。1件も無ければヤフオクは開かない。
-- ・入れるのは空の購入日だけ。もう入っている日付・手で入れた日付・登録済みの商品・SKU は変えない。
-- ・支払い画面を開いた時に入る今の仕組み（20261229030000 / 20261229075000）はそのまま残す。

create table if not exists app.yahoo_payment_checks (
  marketplace_item_id text primary key check (marketplace_item_id ~ '^[a-z]?[0-9]{6,12}$'),
  result text not null check (result in ('paid','unpaid','skipped','unreadable')),
  paid_at timestamptz,
  checked_at timestamptz not null default now(),
  check ((result = 'paid') = (paid_at is not null))
);
comment on table app.yahoo_payment_checks is 'ヤフオクの取引画面で支払い日を最後に確かめた結果（1商品1行）';
alter table app.yahoo_payment_checks enable row level security;
revoke all on app.yahoo_payment_checks from public, anon, authenticated;

-- 確かめる商品：仕入れリストに残っていて、購入日が空のヤフオク。前に見てから時間がたった順。
create or replace function app.yahoo_payment_candidates(p_account_labels text[])
returns jsonb language plpgsql stable security definer set search_path to '' as $$
begin
  if not (auth.uid() is not null and app.is_admin()) then raise exception '管理者認証が必要です' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(x.id order by x.checked_at nulls first, x.id) from (
    select d.marketplace_item_id id, min(c.checked_at) checked_at
    from app.marketplace_purchase_drafts d
    left join app.yahoo_payment_checks c on c.marketplace_item_id = d.marketplace_item_id
    where d.marketplace = 'ヤフオク' and d.state = 'draft' and d.purchased_at is null
      and d.account_label = any(p_account_labels) and d.marketplace_item_id ~ '^[a-z]?[0-9]{6,12}$'
    group by d.marketplace_item_id
    order by min(c.checked_at) nulls first, d.marketplace_item_id
    limit 20) x), '[]'::jsonb);
end $$;

-- 読んだ結果を残し、支払い済みなら空の購入日にだけ入れる。入れた時だけ true。
create or replace function app.yahoo_payment_record(p_item_id text, p_result text, p_paid_at timestamptz default null)
returns boolean language plpgsql security definer set search_path to '' as $$
declare v_paid date := (p_paid_at at time zone 'Asia/Tokyo')::date; v_count integer;
begin
  if not (auth.uid() is not null and app.is_admin()) then raise exception '管理者認証が必要です' using errcode = '42501'; end if;
  if (p_result = 'paid') is distinct from (p_paid_at is not null) or p_paid_at > now() + interval '10 minutes' then
    raise exception '支払い日を確認してください。' using errcode = '22023';
  end if;
  if not exists (select 1 from app.marketplace_purchase_drafts d where d.marketplace = 'ヤフオク' and d.marketplace_item_id = p_item_id) then return false; end if;
  insert into app.yahoo_payment_checks (marketplace_item_id, result, paid_at) values (p_item_id, p_result, p_paid_at)
    on conflict (marketplace_item_id) do update set result = excluded.result, paid_at = excluded.paid_at, checked_at = now();
  if p_result <> 'paid' then return false; end if;
  update app.marketplace_purchase_drafts d set purchased_at = v_paid
    where d.marketplace = 'ヤフオク' and d.marketplace_item_id = p_item_id and d.state = 'draft'
      and d.purchased_at is null and (d.won_on is null or v_paid >= d.won_on);
  get diagnostics v_count = row_count;
  return v_count > 0;
end $$;

revoke all on function app.yahoo_payment_candidates(text[]) from public, anon;
revoke all on function app.yahoo_payment_record(text, text, timestamptz) from public, anon;
grant execute on function app.yahoo_payment_candidates(text[]) to authenticated;
grant execute on function app.yahoo_payment_record(text, text, timestamptz) to authenticated;
