-- 2026-12-29 ユーザー指示：LINEグループに届いた写真・スクショも自動で読み取り、返事の案づくりに使う。
-- 写真そのものは保存しない。届いた時に中身を文字にして（何が写っているか＋読める文字）、発言の横の image_text に残すだけ。
-- 読めるのは管理側のSQLだけ（app.line_group_conversation の image_text）。アプリの利用者・公開キーからは読めない。
alter table app.line_group_messages
  add column image_text text check (length(image_text) <= 6000),
  add column image_attempts smallint not null default 0,
  add column image_next_at timestamptz;

-- 送信が取り消された写真は、読み取った文字も残さない（読み取りより取り消しが先でも同じ）。
create function app.clear_unsent_image_text() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  new.image_text := null;
  return new;
end $$;
create trigger clear_unsent_image_text before update on app.line_group_messages
  for each row when (new.unsent_at is not null and new.image_text is not null) execute function app.clear_unsent_image_text();

-- まだ読んでいない写真（7日以内、5回まで）を借りる。失敗したら5分・10分…と空けて読み直す。
create function app.claim_line_images() returns table(message_id text)
language sql security definer set search_path='' as $$
  with due as (
    select m.message_id from app.line_group_messages m
    where m.kind='image' and m.image_text is null and m.unsent_at is null and m.sent_at>now()-interval '7 days'
      and m.image_attempts<5 and (m.image_next_at is null or m.image_next_at<=now())
    order by m.sent_at desc limit 5 for update skip locked)
  update app.line_group_messages m set image_attempts=m.image_attempts+1, image_next_at=now()+make_interval(mins => 5*(m.image_attempts+1))
    from due where m.message_id=due.message_id returning m.message_id;
$$;
create function app.save_line_image_text(p_message text, p_text text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  if nullif(btrim(p_text),'') is null then return false; end if;
  update app.line_group_messages set image_text=left(btrim(p_text),6000)
    where message_id=p_message and kind='image' and unsent_at is null;
  return found;
end $$;

-- 写真を読む Edge Function（line-group-images）を呼ぶ。読む写真がなければ呼ばない。
create function app.kick_line_images() returns bigint
language plpgsql security invoker set search_path='' as $$
declare dispatch_token text; project_url text; request_id bigint;
begin
  if not exists (select 1 from app.line_group_messages m where m.sent_at>now()-interval '7 days' and m.kind='image' and m.image_text is null
    and m.unsent_at is null and m.image_attempts<5 and (m.image_next_at is null or m.image_next_at<=now())) then return null; end if;
  select decrypted_secret into dispatch_token from vault.decrypted_secrets where name='delivery_push_dispatch_token';
  select decrypted_secret into project_url from vault.decrypted_secrets where name='delivery_push_project_url';
  if dispatch_token is null or project_url is null then return null; end if;
  select net.http_post(url:=project_url||'/functions/v1/line-group-images',
    headers:=jsonb_build_object('Content-Type','application/json','x-delivery-dispatch',dispatch_token),
    body:='{}'::jsonb,timeout_milliseconds:=60000) into request_id;
  return request_id;
end $$;
-- 写真の発言が保存されたら、すぐ読みに行く。ここで失敗しても発言の保存は止めない（5分おきの読み直しにまかせる）。
create function app.read_new_line_image() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  begin perform app.kick_line_images(); exception when others then raise warning 'line image was not requested: %', sqlerrm; end;
  return null;
end $$;
create trigger read_new_line_image after insert on app.line_group_messages
  for each row when (new.kind='image') execute function app.read_new_line_image();

revoke all on function app.clear_unsent_image_text(), app.claim_line_images(), app.save_line_image_text(text,text), app.kick_line_images(), app.read_new_line_image()
  from public, anon, authenticated;
grant execute on function app.claim_line_images(), app.save_line_image_text(text,text) to service_role;

create or replace view app.line_group_conversation with (security_invoker = true) as
select g.name as group_name, m.sent_at at time zone 'Asia/Tokyo' as sent_at_jst,
  coalesce(s.name, n.display_name, '（名前不明）') as sender, m.kind, m.body, m.unsent_at is not null as unsent,
  m.group_id, m.message_id, m.sent_at,
  case when m.kind='image' and m.unsent_at is null then coalesce(m.image_text,
    case when m.image_attempts>=5 and m.image_next_at<=now() then '（写真を読み取れませんでした）' else '（写真を読み取り中）' end) end as image_text
from app.line_group_messages m
join app.line_groups g on g.group_id = m.group_id
left join app.line_group_members n on n.group_id = m.group_id and n.user_id = m.user_id
left join app.delivery_line_links l on l.line_user_id = m.user_id
left join app.staff s on s.id = l.staff_id;
revoke all on app.line_group_conversation from public, anon, authenticated, service_role;
-- すぐに読めなかった写真があるときだけ、5分おきに読み直す。止めるとき：select cron.unschedule('line-group-images');
select cron.schedule('line-group-images','*/5 * * * *','select app.kick_line_images();');
notify pgrst, 'reload schema';
