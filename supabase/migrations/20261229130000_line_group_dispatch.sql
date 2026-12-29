-- 2026-12-29 ユーザー指示：公式LINEとの個別トークをやめて、外注さん1人につき1つのグループで完結させる。
-- 発送のお願い（写真・配送コード）と「作業が止まっている品物」の連絡を、その担当者のグループへ送る。請求書の承認は個別のまま。
-- グループにいる全員に見えるので、担当者と結び付けるのは次の全部がそろうグループだけ：
--   1. グループ名が担当者コードで始まり、担当者名を含む（例「AA 担当者名」）
--   2. 担当者本人の連携済みのLINEが、そのグループにいる（Edge関数がLINEに確かめてから結び付ける）
-- 1つの連絡は1か所にだけ送る。送り先は最初の送信の前に控え、再試行でも変えない。
alter table app.line_groups add column staff_id uuid references app.staff(id) on delete set null,
  add column member_count integer;
create unique index line_groups_staff on app.line_groups(staff_id) where staff_id is not null;

alter table app.delivery_line_outbox add column sent_to text check (sent_to ~ '^[UC][0-9a-f]{32}$'),
  add column group_refused boolean not null default false;
alter table app.staff_line_notice_outbox add column sent_to text check (sent_to ~ '^[UC][0-9a-f]{32}$'),
  add column group_refused boolean not null default false;

-- 再送（新しい再試行キー）のときは、送り先を選び直す。
create function app.reset_line_destination() returns trigger
language plpgsql set search_path='' as $$
begin
  new.sent_to := null;
  if new.group_refused = old.group_refused then new.group_refused := false; end if;
  return new;
end $$;
create trigger reset_line_destination before update of line_retry_key on app.delivery_line_outbox
  for each row when (new.line_retry_key is distinct from old.line_retry_key) execute function app.reset_line_destination();
create trigger reset_line_destination before update of retry_key on app.staff_line_notice_outbox
  for each row when (new.retry_key is distinct from old.retry_key) execute function app.reset_line_destination();

-- 名前から担当者が1人に決まり、まだどちらも結び付いていないときだけ返す。
create function app.line_group_staff_candidate(p_group text)
returns table(staff_id uuid, line_user_id text)
language sql stable security definer set search_path='' as $$
  with g as (
    select upper(regexp_replace(normalize(name, NFKC), '\s', '', 'g')) as name
    from app.line_groups where group_id=p_group and left_at is null and line_groups.staff_id is null and name is not null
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

create function app.bind_line_group(p_group text, p_staff uuid) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(173511029);
  update app.line_groups g set staff_id=p_staff
    where g.group_id=p_group and g.staff_id is null
      and exists (select 1 from app.line_group_staff_candidate(p_group) c where c.staff_id=p_staff);
  return found;
end $$;

create function app.count_line_group(p_group text, p_count integer) returns void
language sql security definer set search_path='' as $$
  update app.line_groups set member_count=p_count where group_id=p_group and member_count is distinct from p_count;
$$;

create function app.live_line_groups() returns setof text
language sql stable security definer set search_path='' as $$
  select group_id from app.line_groups where left_at is null order by created_at limit 50;
$$;

-- 送信中の1件の送り先の候補：控えた送り先、担当者のグループ、担当者本人。
create function app.line_destination(p_kind text, p_id uuid, p_lease uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('sentTo',o.sent_to,'user',l.line_user_id,'group',g.group_id)
  from (
    select sent_to,group_refused,link_id from app.delivery_line_outbox
      where p_kind='shipment' and id=p_id and lease=p_lease and state='sending'
    union all
    select sent_to,group_refused,link_id from app.staff_line_notice_outbox
      where p_kind='notice' and id=p_id and lease=p_lease and state='sending'
  ) o
  join app.delivery_line_links l on l.id=o.link_id and not l.blocked
  left join app.line_groups g on g.staff_id=l.staff_id and g.left_at is null and not o.group_refused;
$$;

create function app.fix_line_destination(p_kind text, p_id uuid, p_lease uuid, p_to text) returns text
language plpgsql security definer set search_path='' as $$
declare v jsonb := app.line_destination(p_kind,p_id,p_lease); v_to text;
begin
  if v is null then return null; end if;
  if v->>'sentTo' is not null then return v->>'sentTo'; end if;
  if p_to is null or p_to not in (v->>'user', coalesce(v->>'group', v->>'user')) then return null; end if;
  if p_kind='shipment' then
    update app.delivery_line_outbox set sent_to=p_to where id=p_id and lease=p_lease and state='sending' returning sent_to into v_to;
  else
    update app.staff_line_notice_outbox set sent_to=p_to where id=p_id and lease=p_lease and state='sending' returning sent_to into v_to;
  end if;
  return v_to;
end $$;

-- LINEがグループへの送信をはっきり断ったとき（受け付けていない）だけ、新しいキーで本人への送信に切り替える。
create function app.refuse_line_group(p_kind text, p_id uuid, p_lease uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare v_key uuid;
begin
  if p_kind='shipment' then
    update app.delivery_line_outbox set line_retry_key=gen_random_uuid(),group_refused=true
      where id=p_id and lease=p_lease and state='sending' and sent_to like 'C%' returning line_retry_key into v_key;
  elsif p_kind='notice' then
    update app.staff_line_notice_outbox set retry_key=gen_random_uuid(),group_refused=true
      where id=p_id and lease=p_lease and state='sending' and sent_to like 'C%' returning retry_key into v_key;
  end if;
  return v_key;
end $$;

-- 会話の記録：公式LINEが抜けたら結び付きを外す。結び付けられそうなグループは 'bind' で知らせる。
create or replace function app.record_line_group_event(
  p_group text, p_kind text, p_at timestamptz,
  p_user text default null, p_message text default null, p_type text default null, p_body text default null)
returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_user text := case when p_user ~ '^U[0-9a-f]{32}$' then p_user end;
begin
  if p_group is null or p_group !~ '^C[0-9a-f]{32}$' or p_at is null
     or p_kind is null or p_kind not in ('join','leave','message','unsend') then return null; end if;
  if p_kind in ('message','unsend') and (p_message is null or length(p_message) not between 1 and 64) then return null; end if;

  insert into app.line_groups(group_id) values (p_group) on conflict do nothing;
  if p_kind = 'join' then
    update app.line_groups set joined_at = p_at, left_at = case when left_at > p_at then left_at end
      where group_id = p_group and (joined_at is null or joined_at < p_at);
  elsif p_kind = 'leave' then
    update app.line_groups set left_at = p_at, staff_id = null
      where group_id = p_group and (joined_at is null or joined_at <= p_at);
    return jsonb_build_object('group', false, 'member', false, 'bind', false);
  elsif p_kind = 'unsend' then
    insert into app.line_group_messages(message_id, group_id, user_id, sent_at, kind, unsent_at)
      values (p_message, p_group, v_user, p_at, 'unsent', p_at)
      on conflict (message_id) do update set body = null, unsent_at = excluded.unsent_at
        where app.line_group_messages.group_id = excluded.group_id and app.line_group_messages.unsent_at is null;
    return jsonb_build_object('group', false, 'member', false, 'bind', false);
  else
    insert into app.line_group_messages(message_id, group_id, user_id, sent_at, kind, body)
      values (p_message, p_group, v_user, p_at, left(coalesce(nullif(p_type, ''), 'other'), 20), left(nullif(p_body, ''), 10000))
      on conflict (message_id) do nothing;
    if v_user is not null then
      insert into app.line_group_members(group_id, user_id) values (p_group, v_user) on conflict do nothing;
    end if;
  end if;
  return jsonb_build_object(
    'group', exists (select 1 from app.line_groups where group_id = p_group and (checked_at is null or checked_at < now() - interval '7 days')),
    'member', v_user is not null and exists (select 1 from app.line_group_members
      where group_id = p_group and user_id = v_user and (checked_at is null or checked_at < now() - interval '30 days')),
    'bind', exists (select 1 from app.line_group_staff_candidate(p_group)));
end $$;

revoke all on function app.reset_line_destination(), app.line_group_staff_candidate(text), app.bind_line_group(text,uuid),
  app.count_line_group(text,integer), app.live_line_groups(), app.line_destination(text,uuid,uuid),
  app.fix_line_destination(text,uuid,uuid,text), app.refuse_line_group(text,uuid,uuid) from public, anon, authenticated;
grant execute on function app.line_group_staff_candidate(text), app.bind_line_group(text,uuid),
  app.count_line_group(text,integer), app.live_line_groups(), app.line_destination(text,uuid,uuid),
  app.fix_line_destination(text,uuid,uuid,text), app.refuse_line_group(text,uuid,uuid) to service_role;
notify pgrst, 'reload schema';
