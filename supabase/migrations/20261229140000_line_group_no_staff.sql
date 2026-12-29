-- 2026-12-29：全体への周知用など、担当者のものではないLINEグループ。名前が変わっても担当者と自動で結び付けず、発送のお願いを送らない。
alter table app.line_groups add column no_staff boolean not null default false,
  add constraint line_groups_no_staff check (not no_staff or staff_id is null);
comment on column app.line_groups.no_staff is '担当者のグループではない。名前からの自動の結び付けをしない';

create or replace function app.line_group_staff_candidate(p_group text)
returns table(staff_id uuid, line_user_id text)
language sql stable security definer set search_path='' as $$
  with g as (
    select upper(regexp_replace(normalize(name, NFKC), '\s', '', 'g')) as name
    from app.line_groups where group_id=p_group and left_at is null and not no_staff and line_groups.staff_id is null and name is not null
  ), named as (
    select s.id, count(*) over () as n from g join app.staff s on s.is_active and nullif(btrim(s.code),'') is not null
      and starts_with(g.name, upper(s.code))
    cross join lateral (select upper(replace(regexp_replace(normalize(s.name, NFKC), '\s', '', 'g'), '株式会社', '')) as name) p
    where p.name <> '' and position(p.name in g.name) > 0
  )
  select named.id, l.line_user_id from named
  join app.delivery_line_links l on l.staff_id=named.id and not l.blocked
  where named.n=1 and not exists (select 1 from app.line_groups b where b.staff_id=named.id);
$$;
