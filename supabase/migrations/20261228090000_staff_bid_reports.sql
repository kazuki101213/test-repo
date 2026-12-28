-- 2026-12-28 ユーザー指示：ヤフオク入札を頼んでいる担当者（吉光さん）が、公式LINEに決まった文「入札開始」「入札終了」を送ると、
-- 送った日時を記録する。請求書の確認画面で「ヤフオク入札作業」のチェックした日と照らし合わせる。
-- 数え方：「入札開始」を送った日（日本時間）を入札した日とする。同じ日に何回送っても1日。「入札終了」は数えず、そろっているかのチェックだけ。
create table app.staff_bid_reports (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references app.staff(id),
  kind text not null check (kind in ('start','end')),
  reported_at timestamptz not null,
  event_id text not null unique check (length(event_id) between 1 and 128),
  created_at timestamptz not null default now()
);
create index staff_bid_reports_staff_time on app.staff_bid_reports(staff_id, reported_at);
alter table app.staff_bid_reports enable row level security;
revoke all on app.staff_bid_reports from public, anon, authenticated;

-- 公式LINEの受け取り（Edge関数 delivery-line、service_role）から呼ぶ。つながっている有効な担当者だけ記録する。
-- 初めて記録したときだけ、返事に使う日時を返す（LINEの再送で二重に記録・返事しない）。
create function app.record_staff_bid_report(p_event text, p_user text, p_kind text, p_at timestamptz)
returns timestamptz
language plpgsql security definer set search_path='' as $$
declare v_staff uuid; v_id uuid;
begin
  if p_user !~ '^U[0-9a-f]{32}$' or p_event is null or length(p_event) not between 1 and 128
     or p_kind not in ('start','end') or p_at is null then return null; end if;
  select l.staff_id into v_staff from app.delivery_line_links l
    join app.staff s on s.id=l.staff_id and s.is_active
    where l.line_user_id=p_user and not l.blocked;
  if v_staff is null then return null; end if;
  insert into app.staff_bid_reports(staff_id,kind,reported_at,event_id)
    values (v_staff,p_kind,p_at,p_event) on conflict (event_id) do nothing returning id into v_id;
  if v_id is null then return null; end if;
  return p_at;
end $$;

-- 請求書の確認画面（管理者だけ）：その月の日ごとに、開始・終了の連絡があったか。
-- 終了は、その日の最初の開始から24時間以内に来たものを、その日の終了とみなす（0時をまたいでも始めた日の1日）。
create function app.staff_bid_report_days(p_staff uuid, p_month text)
returns table(day date, started boolean, ended boolean, first_start timestamptz)
language plpgsql stable security definer set search_path='' as $$
declare v_from date;
begin
  if not (select app.is_admin()) then raise exception '管理者だけが見られます'; end if;
  if p_month !~ '^\d{4}-\d{2}$' then raise exception '月の形が正しくありません'; end if;
  v_from := (p_month||'-01')::date;
  return query
  with r as (
    select kind, reported_at, (reported_at at time zone 'Asia/Tokyo')::date d
    from app.staff_bid_reports where staff_id=p_staff
      and reported_at >= (v_from::timestamp at time zone 'Asia/Tokyo') - interval '1 day'
      and reported_at < ((v_from + interval '1 month')::timestamp at time zone 'Asia/Tokyo') + interval '1 day'
  ), s as (
    select d, min(reported_at) t from r where kind='start' group by d
  )
  select s.d, true,
    exists(select 1 from r e where e.kind='end' and e.reported_at>=s.t and e.reported_at<s.t+interval '24 hours'),
    s.t
  from s where s.d >= v_from and s.d < (v_from + interval '1 month')::date
  order by 1;
end $$;

revoke all on function app.record_staff_bid_report(text,text,text,timestamptz), app.staff_bid_report_days(uuid,text) from public, anon, authenticated;
grant execute on function app.record_staff_bid_report(text,text,text,timestamptz) to service_role;
grant execute on function app.staff_bid_report_days(uuid,text) to authenticated;
notify pgrst, 'reload schema';
