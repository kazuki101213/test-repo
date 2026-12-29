-- 2026-12-29 ユーザー指示：ヤフオク入札は吉光さんが月・水・金、長部が日曜。吉光さんが自分の「作業日」を1か月ごとに納品アプリで送る。
-- 担当の曜日は最初から全部が作業日で、作業しない日だけ外す。表に残すのは「作業しない日」（作業日＝担当の曜日から除いたもの）。
-- 送ったあとも変更できる（過ぎた日だけは変えられない）。送った・変わったときは管理アプリの通知で長部に知らせ、ダッシュボードにも出す。
-- 1人・1か月で1行。days が空＝その月は担当の日を全部作業する。行がない＝まだ届いていない。
create table app.bid_assignments (
  staff_id uuid primary key references app.staff(id) on delete cascade,
  weekdays smallint[] not null check (cardinality(weekdays) between 1 and 7 and weekdays <@ array[0,1,2,3,4,5,6]::smallint[]),
  created_at timestamptz not null default now()
);
comment on table app.bid_assignments is 'ヤフオク入札の担当の曜日（0=日曜〜6=土曜）。2026-12-29：吉光=月水金、長部=日。';
create table app.bid_days_off_months (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references app.staff(id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  days date[] not null default '{}' check (cardinality(days) <= 31),
  version integer not null default 1,
  sent_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (staff_id, month)
);
comment on table app.bid_days_off_months is '入札の担当の曜日のうち、作業しない日（1人・1か月で1行）。days が空なら全部作業する月。';
alter table app.bid_assignments enable row level security;
alter table app.bid_days_off_months enable row level security;
revoke all on app.bid_assignments, app.bid_days_off_months from public, anon, authenticated;

insert into app.bid_assignments(staff_id, weekdays)
  select id, array[1,3,5]::smallint[] from app.staff where id='6c5d2bef-9a7c-44cb-9c54-ee61be563f2f' and name='株式会社吉光';
insert into app.bid_assignments(staff_id, weekdays)
  select id, array[0]::smallint[] from app.staff where code='AA' and is_owner and exists (select 1 from app.bid_assignments);

-- 日ごとの一覧（先月〜来月）：その日の担当と、作業日かどうか（is_workday）。is_owner でない行の is_workday=false の日は長部が入札する。SELECT で読む。画面の利用者には開けない。
create view app.v_bid_days with (security_invoker = true) as
select d.day::date as day, extract(dow from d.day)::integer as weekday, a.staff_id, coalesce(s.display_name, s.name) as staff_name, coalesce(s.is_owner, false) as is_owner,
  not coalesce(d.day::date = any(m.days), false) as is_workday, m.id is not null as month_sent, m.updated_at as sent_at
from app.bid_assignments a
join app.staff s on s.id = a.staff_id and s.is_active
cross join lateral (select date_trunc('month', now() at time zone 'Asia/Tokyo') as this_month) t
cross join lateral generate_series(t.this_month - interval '1 month', t.this_month + interval '2 months' - interval '1 day', interval '1 day') d(day)
left join app.bid_days_off_months m on m.staff_id = a.staff_id and m.month = date_trunc('month', d.day)::date
where extract(dow from d.day)::smallint = any(a.weekdays);
revoke all on app.v_bid_days from public, anon, authenticated;

-- 1人分の内容（今月と来月の2か月分。2026-12-29 ユーザー指示）。画面用の中の部品で、直接は呼べない。
create function app.bid_calendar_for(p_staff uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'staff_id', a.staff_id, 'staff_name', coalesce(s.display_name, s.name), 'today', (now() at time zone 'Asia/Tokyo')::date, 'weekdays', to_jsonb(a.weekdays),
    'months', (select jsonb_agg(jsonb_build_object('month', to_char(g.month, 'YYYY-MM'), 'days', coalesce(to_jsonb(m.days), '[]'::jsonb), 'sent_at', m.updated_at) order by g.month)
      from generate_series(date_trunc('month', now() at time zone 'Asia/Tokyo'), date_trunc('month', now() at time zone 'Asia/Tokyo') + interval '1 month', interval '1 month') g(month)
      left join app.bid_days_off_months m on m.staff_id = a.staff_id and m.month = g.month::date))
  from app.bid_assignments a join app.staff s on s.id = a.staff_id and s.is_active
  where a.staff_id = p_staff;
$$;

-- 納品アプリ：自分の分だけ読む。入札の担当でなければ null。
create function app.my_bid_calendar() returns jsonb
language sql stable security definer set search_path='' as $$ select app.bid_calendar_for(app.current_staff_id()) $$;

-- 納品アプリ：自分の1か月分を送る・変える。同じ内容なら何も変えず、知らせない。
create function app.save_my_bid_days_off(p_month text, p_days date[]) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_staff uuid := app.current_staff_id(); v_weekdays smallint[]; v_today date := (now() at time zone 'Asia/Tokyo')::date;
  v_month date; v_old app.bid_days_off_months; v_days date[]; v_row app.bid_days_off_months;
begin
  select a.weekdays into v_weekdays from app.bid_assignments a join app.staff s on s.id = a.staff_id and s.is_active where a.staff_id = v_staff;
  if v_weekdays is null then raise exception '入札の担当者だけが送れます' using errcode='42501'; end if;
  if p_month is null or p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' then raise exception '月の形が正しくありません'; end if;
  v_month := (p_month || '-01')::date;
  if v_month < date_trunc('month', v_today)::date or v_month > (date_trunc('month', v_today) + interval '1 month')::date then
    raise exception '今月と来月の分だけ送れます';
  end if;
  if p_days is null or cardinality(p_days) > 31 or exists (select 1 from unnest(p_days) d where d is null
      or date_trunc('month', d)::date <> v_month or not extract(dow from d)::smallint = any(v_weekdays)) then
    raise exception 'その月の担当の日だけを選んでください';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('bid-days-off:' || v_staff::text, 0));
  select * into v_old from app.bid_days_off_months where staff_id = v_staff and month = v_month;
  -- 過ぎた日は、前に送った内容のまま残す。
  select coalesce(array_agg(distinct d order by d), '{}') into v_days from (
    select d from unnest(p_days) d where d >= v_today
    union all select d from unnest(v_old.days) d where d < v_today) x;
  if v_old.id is null or v_old.days <> v_days then
    insert into app.bid_days_off_months(staff_id, month, days) values (v_staff, v_month, v_days)
      on conflict (staff_id, month) do update set days = excluded.days, version = bid_days_off_months.version + 1, updated_at = clock_timestamp()
      returning * into v_row;
    perform app.enqueue_admin_push('bid_days_off', v_row.id, null, v_staff, v_month, v_row.version, v_row.updated_at);
  end if;
  return app.bid_calendar_for(v_staff);
end $$;

-- 管理アプリのダッシュボード（管理者だけ）：長部以外の担当者の、今月と来月。
create function app.bid_days_off_overview() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not coalesce(app.is_admin(), false) or not exists (select 1 from app.staff where id = app.current_staff_id() and is_active) then
    raise exception '管理者だけが見られます' using errcode='42501';
  end if;
  -- owner：担当者が作業しない日に入札する人（長部）。weekdays は長部の担当の曜日。
  return (select coalesce(jsonb_agg(app.bid_calendar_for(a.staff_id) || jsonb_build_object('owner',
      (select jsonb_build_object('name', coalesce(o.display_name, o.name), 'weekdays', to_jsonb(oa.weekdays))
        from app.bid_assignments oa join app.staff o on o.id = oa.staff_id and o.is_active where coalesce(o.is_owner, false) limit 1)) order by s.code), '[]'::jsonb)
    from app.bid_assignments a join app.staff s on s.id = a.staff_id and s.is_active where not coalesce(s.is_owner, false));
end $$;

-- 通知の文。例：「株式会社吉光：1月の作業日が届きました。作業しない日は 6日（水）、8日（金）です。」2回目からは「変わりました」。
create function app.bid_days_off_message(p_id uuid) returns text
language sql stable security definer set search_path='' as $$
  select coalesce(s.display_name, s.name) || '：' || extract(month from m.month)::integer || '月の作業日が' || case when m.version = 1 then '届きました。' else '変わりました。' end
    || case when cardinality(m.days) = 0 then '作業しない日はありません。'
       else '作業しない日は ' || (select string_agg(extract(day from d)::integer || '日（' || substr('日月火水木金土', extract(dow from d)::integer + 1, 1) || '）', '、' order by d) from unnest(m.days) d) || 'です。' end
  from app.bid_days_off_months m join app.staff s on s.id = m.staff_id where m.id = p_id;
$$;

-- 毎月のお願い（まだ止めてある。長部の了承が出るまで cron に入れない）：翌月分がまだの担当者のLINEグループへ1通。
-- 始めるとき（毎月25日 10:00 日本時間）：select cron.schedule('bid-days-off-reminder','0 1 25 * *','select app.queue_bid_days_off_reminder();');
create function app.queue_bid_days_off_reminder() returns integer
language plpgsql security definer set search_path='' as $$
declare v_next date := (date_trunc('month', now() at time zone 'Asia/Tokyo') + interval '1 month')::date; v_count integer;
begin
  insert into app.staff_line_notice_outbox(staff_id, body, link_id)
  select s.id, 'お疲れ様です。' || extract(month from v_next)::integer || '月のヤフオク入札作業日の確認をお願いいたします。' || E'\n\n'
    || '納品アプリの「入札計算ツール」にある「作業日」のタブで、作業しない日だけ押して外し、送ってください。全部作業できる場合も、そのまま送っていただけると助かります。' || E'\n'
    || 'https://test-repo-delivery.vercel.app/#bid-work-days', l.id
  from app.bid_assignments a
  join app.staff s on s.id = a.staff_id and s.is_active and not coalesce(s.is_owner, false)
  join app.line_groups g on g.staff_id = s.id and g.left_at is null
  join app.delivery_line_links l on l.staff_id = s.id and not l.blocked
  where not exists (select 1 from app.bid_days_off_months m where m.staff_id = s.id and m.month = v_next)
    and not exists (select 1 from app.staff_line_notice_outbox o where o.staff_id = s.id and o.state in ('pending','sending') and position('#bid-work-days' in o.body) > 0);
  get diagnostics v_count = row_count;
  return v_count;
end $$;

revoke all on function app.bid_calendar_for(uuid), app.my_bid_calendar(), app.save_my_bid_days_off(text, date[]), app.bid_days_off_overview(), app.bid_days_off_message(uuid), app.queue_bid_days_off_reminder() from public, anon, authenticated;
grant execute on function app.my_bid_calendar(), app.save_my_bid_days_off(text, date[]), app.bid_days_off_overview() to authenticated;

alter table app.admin_push_events drop constraint admin_push_events_kind_check;
alter table app.admin_push_events add constraint admin_push_events_kind_check
  check (kind in ('malfunction','action','photo_review','invoice','receipts','packing_photo','malfunction_message','sale','buyer_message','bid_days_off'));

do $patch$ declare original text; patched text; begin
  original := pg_get_functiondef('app.claim_admin_push()'::regprocedure);
  patched := replace(original, 'when e.kind = ''buyer_message'' then coalesce(bm.buyer_name,''購入者'')',
    'when e.kind = ''buyer_message'' then coalesce(bm.buyer_name,''購入者'') when e.kind = ''bid_days_off'' then app.bid_days_off_message(e.source_id)');
  if patched = original then raise exception 'Bid days off notification text anchor missing'; end if;
  original := patched;
  -- 続けて変えたときは、いちばん新しい内容の1通だけ送る。
  patched := replace(original, 'when ''buyer_message'' then bm.id is not null and bm.resolved_at is null',
    'when ''buyer_message'' then bm.id is not null and bm.resolved_at is null' || chr(10) ||
    '        when ''bid_days_off'' then exists(select 1 from app.bid_days_off_months bo where bo.id=e.source_id and bo.version=e.source_version)');
  if patched = original then raise exception 'Bid days off notification eligibility anchor missing'; end if;
  execute patched;
end $patch$;
notify pgrst, 'reload schema';
