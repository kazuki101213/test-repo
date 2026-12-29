-- 2026-12-29 ユーザー指示：公式LINEを外注さんごとのグループに入れ、グループの会話を後から読めるように保存する。
-- 保存するのは、公式LINEが入ったグループの会話だけ（個別トークは保存しない）。
-- 文字とファイル名だけを保存し、写真・動画・音声の中身は保存しない（種類だけ残す）。送信の取り消しがあれば本文を消す。
-- アプリの利用者・公開キーからは読めない。受け取り口（Edge関数 delivery-line、service_role）だけが下の関数で書く。
create table app.line_groups (
  group_id text primary key check (group_id ~ '^C[0-9a-f]{32}$'),
  name text check (length(name) <= 200),
  checked_at timestamptz,
  joined_at timestamptz,
  left_at timestamptz,
  created_at timestamptz not null default now()
);
create table app.line_group_members (
  group_id text not null references app.line_groups(group_id) on delete cascade,
  user_id text not null check (user_id ~ '^U[0-9a-f]{32}$'),
  display_name text check (length(display_name) <= 200),
  checked_at timestamptz,
  primary key (group_id, user_id)
);
create table app.line_group_messages (
  message_id text primary key check (length(message_id) between 1 and 64),
  group_id text not null references app.line_groups(group_id) on delete cascade,
  user_id text,
  sent_at timestamptz not null,
  kind text not null check (length(kind) between 1 and 20),
  body text check (length(body) <= 10000),
  unsent_at timestamptz
);
create index line_group_messages_group_time on app.line_group_messages(group_id, sent_at);
alter table app.line_groups enable row level security;
alter table app.line_group_members enable row level security;
alter table app.line_group_messages enable row level security;
revoke all on app.line_groups, app.line_group_members, app.line_group_messages from public, anon, authenticated, service_role;

-- 1件のイベントを記録する。返すのは、名前をまだ知らない（またはグループは7日、人は30日以上前に確かめた）ものがあるかだけ。
-- LINEの再送で同じ発言が2回来ても1件。取り消しが先に届いた発言は、後から本文を入れない。
create function app.record_line_group_event(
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
    update app.line_groups set left_at = p_at
      where group_id = p_group and (joined_at is null or joined_at <= p_at);
    return jsonb_build_object('group', false, 'member', false);
  elsif p_kind = 'unsend' then
    insert into app.line_group_messages(message_id, group_id, user_id, sent_at, kind, unsent_at)
      values (p_message, p_group, v_user, p_at, 'unsent', p_at)
      on conflict (message_id) do update set body = null, unsent_at = excluded.unsent_at
        where app.line_group_messages.group_id = excluded.group_id and app.line_group_messages.unsent_at is null;
    return jsonb_build_object('group', false, 'member', false);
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
      where group_id = p_group and user_id = v_user and (checked_at is null or checked_at < now() - interval '30 days')));
end $$;

-- LINEから読んだグループ名・表示名を入れる（読めなかったときは呼ばない）。
create function app.name_line_group(p_group text, p_name text, p_user text default null)
returns void
language plpgsql security definer set search_path='' as $$
begin
  if nullif(btrim(p_name), '') is null then return; end if;
  if p_user is null then
    update app.line_groups set name = left(btrim(p_name), 200), checked_at = now() where group_id = p_group;
  else
    update app.line_group_members set display_name = left(btrim(p_name), 200), checked_at = now()
      where group_id = p_group and user_id = p_user;
  end if;
end $$;

revoke all on function app.record_line_group_event(text,text,timestamptz,text,text,text,text), app.name_line_group(text,text,text) from public, anon, authenticated;
grant execute on function app.record_line_group_event(text,text,timestamptz,text,text,text,text), app.name_line_group(text,text,text) to service_role;

-- 管理側のSQLで読むための一覧（担当者とLINEがつながっている人は担当者名で出す）。アプリからは読めない。
create view app.line_group_conversation with (security_invoker = true) as
select g.name as group_name, m.sent_at at time zone 'Asia/Tokyo' as sent_at_jst,
  coalesce(s.name, n.display_name, '（名前不明）') as sender, m.kind, m.body, m.unsent_at is not null as unsent,
  m.group_id, m.message_id, m.sent_at
from app.line_group_messages m
join app.line_groups g on g.group_id = m.group_id
left join app.line_group_members n on n.group_id = m.group_id and n.user_id = m.user_id
left join app.delivery_line_links l on l.line_user_id = m.user_id
left join app.staff s on s.id = l.staff_id;
revoke all on app.line_group_conversation from public, anon, authenticated, service_role;
notify pgrst, 'reload schema';
