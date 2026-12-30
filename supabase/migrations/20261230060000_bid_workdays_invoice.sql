-- 2026-12-30 ユーザー指示：入札の「作業日」と請求書を1つの流れにする。
-- 1. 前の月の25日までに送った作業日（予定）が、請求書を初めて開いたときのチェックになる。
-- 2. 請求書を作るときに、実際に作業した日を選び直す。
-- 3. 請求書を送る・直すと、選んだ日が「実際に作業した日」として作業日の表にも入る。
-- 予定（bid_days_off_months）と実際の日（bid_work_months）は別の表に分け、予定だけで請求に入ることはない。金額の計算（fill_delivery_invoice）は変えない。
alter table app.bid_assignments add column started_on date;
comment on column app.bid_assignments.started_on is '入札を任せ始めた日。これより前の日は担当の日に数えない。空なら区切りなし。';

create table app.bid_work_months (
  staff_id uuid not null references app.staff(id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  days date[] not null default '{}' check (cardinality(days) <= 31),
  recorded_through date not null,
  updated_at timestamptz not null default now(),
  primary key (staff_id, month),
  check (recorded_through < (month + interval '1 month')::date)
);
comment on table app.bid_work_months is '入札で実際に作業した日（1人・1か月で1行）。請求書の「ヤフオク入札作業日」と同じ。recorded_through までの日は、days になければ作業していない日。それより後は予定で見る。';
alter table app.bid_work_months enable row level security;
revoke all on app.bid_work_months from public, anon, authenticated;

-- 請求書を保存したら、選んだ日を写す。担当者だけ・任せ始めた月からで、請求書そのものは変えない。
create function app.sync_bid_work_from_invoice() returns trigger
language plpgsql security definer set search_path='' as $$
declare v_days date[]; v_today date := (now() at time zone 'Asia/Tokyo')::date;
begin
  if not exists (select 1 from app.bid_assignments a where a.staff_id = new.staff_id
      and new.billing_month >= date_trunc('month', coalesce(a.started_on, a.created_at at time zone 'Asia/Tokyo'))::date) then return null; end if;
  select coalesce(array_agg(distinct (x->>'date')::date order by (x->>'date')::date), '{}') into v_days
    from jsonb_array_elements(new.extras) x where x->>'description' = 'ヤフオク入札作業日' and x->>'date' is not null;
  -- 今日の分は、これから作業するかもしれないので、チェックがなくても「作業していない」とは決めない。
  insert into app.bid_work_months as w (staff_id, month, days, recorded_through)
    values (new.staff_id, new.billing_month, v_days, greatest(new.billing_month - 1, least((new.billing_month + interval '1 month')::date - 1, v_today - 1)))
    on conflict (staff_id, month) do update set days = excluded.days, recorded_through = greatest(w.recorded_through, excluded.recorded_through), updated_at = clock_timestamp()
      where w.days <> excluded.days or w.recorded_through < excluded.recorded_through;
  return null;
end $$;
revoke all on function app.sync_bid_work_from_invoice() from public, anon, authenticated;
create trigger bid_work_from_invoice after insert or update of extras on app.delivery_invoices
  for each row execute function app.sync_bid_work_from_invoice();

-- 日ごとの一覧：実際の日が決まっている日は実際の日、これからの日は予定。担当の曜日でない日に作業した日も入れる。
create or replace view app.v_bid_days with (security_invoker = true) as
select d.day::date as day, extract(dow from d.day)::integer as weekday, a.staff_id, coalesce(s.display_name, s.name) as staff_name, coalesce(s.is_owner, false) as is_owner,
  case when r.recorded then d.day::date = any(w.days) else not coalesce(d.day::date = any(m.days), false) end as is_workday,
  m.id is not null as month_sent, m.updated_at as sent_at, r.recorded as is_recorded
from app.bid_assignments a
join app.staff s on s.id = a.staff_id and s.is_active
cross join lateral (select date_trunc('month', now() at time zone 'Asia/Tokyo') as this_month) t
cross join lateral generate_series(t.this_month - interval '1 month', t.this_month + interval '2 months' - interval '1 day', interval '1 day') d(day)
left join app.bid_days_off_months m on m.staff_id = a.staff_id and m.month = date_trunc('month', d.day)::date
left join app.bid_work_months w on w.staff_id = a.staff_id and w.month = date_trunc('month', d.day)::date
cross join lateral (select coalesce(d.day::date <= w.recorded_through or d.day::date = any(w.days), false) as recorded) r
where (extract(dow from d.day)::smallint = any(a.weekdays) and (a.started_on is null or d.day::date >= a.started_on)) or coalesce(d.day::date = any(w.days), false);
revoke all on app.v_bid_days from public, anon, authenticated;

create or replace function app.bid_calendar_for(p_staff uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'staff_id', a.staff_id, 'staff_name', coalesce(s.display_name, s.name), 'today', (now() at time zone 'Asia/Tokyo')::date, 'weekdays', to_jsonb(a.weekdays), 'started_on', a.started_on,
    'months', (select jsonb_agg(jsonb_build_object('month', to_char(g.month, 'YYYY-MM'), 'days', coalesce(to_jsonb(m.days), '[]'::jsonb), 'sent_at', m.updated_at,
        'worked', to_jsonb(w.days), 'recorded_through', w.recorded_through) order by g.month)
      from generate_series(date_trunc('month', now() at time zone 'Asia/Tokyo'), date_trunc('month', now() at time zone 'Asia/Tokyo') + interval '1 month', interval '1 month') g(month)
      left join app.bid_days_off_months m on m.staff_id = a.staff_id and m.month = g.month::date
      left join app.bid_work_months w on w.staff_id = a.staff_id and w.month = g.month::date))
  from app.bid_assignments a join app.staff s on s.id = a.staff_id and s.is_active
  where a.staff_id = p_staff;
$$;

-- 請求書の画面：その月の予定（planned）と、実際に作業した日（worked）。本人と管理者だけ。担当でない人・任せる前の月は null。
create function app.bid_invoice_days(p_staff uuid, p_month text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_month date;
begin
  if not coalesce(p_staff = app.current_staff_id() or app.is_admin(), false)
    or not exists (select 1 from app.staff where id = app.current_staff_id() and is_active) then raise exception 'この作業日を見る権限がありません' using errcode='42501'; end if;
  if p_month is null or p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' then raise exception '月の形が正しくありません'; end if;
  v_month := (p_month || '-01')::date;
  return (select jsonb_build_object(
      'planned', (select coalesce(jsonb_agg(d.day::date order by d.day), '[]'::jsonb) from generate_series(v_month, v_month + interval '1 month' - interval '1 day', interval '1 day') d(day)
        where extract(dow from d.day)::smallint = any(a.weekdays) and (a.started_on is null or d.day::date >= a.started_on) and not coalesce(d.day::date = any(m.days), false)),
      'worked', to_jsonb(w.days), 'recorded_through', w.recorded_through)
    from app.bid_assignments a
    left join app.bid_days_off_months m on m.staff_id = a.staff_id and m.month = v_month
    left join app.bid_work_months w on w.staff_id = a.staff_id and w.month = v_month
    where a.staff_id = p_staff and v_month >= date_trunc('month', coalesce(a.started_on, a.created_at at time zone 'Asia/Tokyo'))::date);
end $$;
revoke all on function app.bid_invoice_days(uuid, text) from public, anon, authenticated;
grant execute on function app.bid_invoice_days(uuid, text) to authenticated;

-- 2026-12-30 ユーザー指示：管理者のログインでも「作業日」を見られるようにする。見るだけで、管理者が自分の分として送ることはDBでも止める。
do $patch$ declare original text := pg_get_functiondef('app.save_my_bid_days_off(text,date[])'::regprocedure); patched text; begin
  patched := replace(original, 'and s.is_active where a.staff_id = v_staff;', 'and s.is_active and s.role <> ''admin'' where a.staff_id = v_staff;');
  if patched = original then raise exception 'save_my_bid_days_off anchor missing'; end if;
  execute patched;
end $patch$;

-- 2026-12-30 ユーザー指示「作業した日してない日を書いといて」：吉光さんの12月は 21・23・25・28日の4日（共有シートの〇×）。始めた日は21日。30日から1月3日は会社の休み。
update app.bid_assignments a set started_on = '2026-12-21'
  from app.staff s where s.id = a.staff_id and s.id = '6c5d2bef-9a7c-44cb-9c54-ee61be563f2f' and s.name = '株式会社吉光';
insert into app.bid_work_months(staff_id, month, days, recorded_through)
  select a.staff_id, '2026-12-01', array['2026-12-21','2026-12-23','2026-12-25','2026-12-28']::date[], '2026-12-31'
  from app.bid_assignments a join app.staff s on s.id = a.staff_id
  where s.id = '6c5d2bef-9a7c-44cb-9c54-ee61be563f2f' and s.name = '株式会社吉光';
notify pgrst, 'reload schema';
