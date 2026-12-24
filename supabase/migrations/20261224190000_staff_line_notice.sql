-- 2026-12-24 ユーザー指示：「作業が止まっている品物」を、請求書の承認とは別に公式LINEで担当者へ送る。
-- 文は送る時点の app.stalled_items_text を控える。送るのは管理者がキューに入れた分だけ。
create table app.staff_line_notice_outbox (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references app.staff(id),
  body text not null check (char_length(btrim(body)) between 1 and 4800),
  link_id uuid,
  retry_key uuid not null unique default gen_random_uuid(),
  state text not null default 'pending' check (state in ('pending','sending','sent','failed','link_changed')),
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  next_attempt_at timestamptz not null default now(),
  first_attempt_at timestamptz,
  sent_at timestamptz,
  last_status integer,
  lease uuid
);
create index staff_line_notice_due on app.staff_line_notice_outbox(next_attempt_at)
  where state in ('pending','sending');
alter table app.staff_line_notice_outbox enable row level security;
revoke all on app.staff_line_notice_outbox from public,anon,authenticated;
grant select,update on app.staff_line_notice_outbox to service_role;

-- 管理者だけ：担当者の今の「作業が止まっている品物」を送る列に入れる。
create function app.queue_stalled_items_line(p_staff uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare v_id uuid; v_link uuid;
begin
  if auth.uid() is not null and not (select app.is_admin()) then
    raise exception '管理者だけが送れます';
  end if;
  select l.id into v_link from app.delivery_line_links l
    join app.staff s on s.id=l.staff_id and s.is_active
    where l.staff_id=p_staff and not l.blocked;
  if v_link is null then raise exception 'この担当者は公式LINEとつながっていません'; end if;
  insert into app.staff_line_notice_outbox(staff_id,body,link_id)
    values (p_staff, app.stalled_items_text(p_staff), v_link) returning id into v_id;
  return v_id;
end $$;

create function app.claim_staff_line_notice()
returns table(id uuid,lease uuid,retry_key uuid,body text)
language plpgsql security invoker set search_path='' as $$
begin
  update app.staff_line_notice_outbox o set state='link_changed',lease=null
  where o.state in ('pending','sending') and o.next_attempt_at<=now()
    and not exists(select 1 from app.delivery_line_links l where l.staff_id=o.staff_id and l.id=o.link_id and not l.blocked);
  update app.staff_line_notice_outbox o set state='failed',lease=null
  where o.state in ('pending','sending') and o.next_attempt_at<=now()
    and (o.attempts>=5 or o.first_attempt_at<=now()-interval '23 hours'
      or not exists(select 1 from app.staff s where s.id=o.staff_id and s.is_active));
  return query with due as (
    select o.id from app.staff_line_notice_outbox o
    join app.delivery_line_links l on l.id=o.link_id and l.staff_id=o.staff_id and not l.blocked
    join app.staff s on s.id=o.staff_id and s.is_active
    where o.state in ('pending','sending') and o.next_attempt_at<=now()
    order by o.next_attempt_at,o.id limit 5 for update of o skip locked
  ), claimed as (
    update app.staff_line_notice_outbox o
    set state='sending',lease=gen_random_uuid(),attempts=o.attempts+1,
      first_attempt_at=coalesce(o.first_attempt_at,now()),next_attempt_at=now()+interval '2 minutes'
    from due d where o.id=d.id
    returning o.id,o.lease,o.retry_key,o.body
  ) select c.id,c.lease,c.retry_key,c.body from claimed c;
end $$;

create function app.staff_line_notice_recipient(p_id uuid,p_lease uuid) returns text
language sql security invoker set search_path='' as $$
  select l.line_user_id from app.staff_line_notice_outbox o
  join app.delivery_line_links l on l.id=o.link_id and l.staff_id=o.staff_id and not l.blocked
  join app.staff s on s.id=o.staff_id and s.is_active
  where o.id=p_id and o.lease=p_lease and o.state='sending' and o.next_attempt_at>now();
$$;

create function app.finish_staff_line_notice(p_id uuid,p_lease uuid,p_state text,p_status integer)
returns void language sql security invoker set search_path='' as $$
  update app.staff_line_notice_outbox
  set state=p_state,last_status=p_status,lease=null,
    sent_at=case when p_state='sent' then now() end,
    next_attempt_at=now()+interval '1 minute'*power(2,attempts-1)
  where id=p_id and lease=p_lease and state='sending' and p_state in ('pending','sent','failed');
$$;

create function app.kick_staff_line_notice() returns bigint
language plpgsql security invoker set search_path='' as $$
declare dispatch_token text; project_url text; request_id bigint;
begin
  if not exists(select 1 from app.staff_line_notice_outbox o
    where o.state in ('pending','sending') and o.next_attempt_at<=now()) then return null; end if;
  select decrypted_secret into dispatch_token from vault.decrypted_secrets where name='delivery_push_dispatch_token';
  select decrypted_secret into project_url from vault.decrypted_secrets where name='delivery_push_project_url';
  if dispatch_token is null or project_url is null then return null; end if;
  select net.http_post(url:=project_url||'/functions/v1/delivery-line',
    headers:=jsonb_build_object('Content-Type','application/json','x-delivery-dispatch',dispatch_token),
    body:='{"action":"dispatch-staff-notices"}'::jsonb,timeout_milliseconds:=35000) into request_id;
  return request_id;
end $$;

revoke all on function app.queue_stalled_items_line(uuid),app.claim_staff_line_notice(),
  app.staff_line_notice_recipient(uuid,uuid),app.finish_staff_line_notice(uuid,uuid,text,integer),
  app.kick_staff_line_notice() from public,anon,authenticated;
grant execute on function app.queue_stalled_items_line(uuid) to authenticated;
grant execute on function app.claim_staff_line_notice(),app.staff_line_notice_recipient(uuid,uuid),
  app.finish_staff_line_notice(uuid,uuid,text,integer) to service_role;
select cron.schedule('staff-line-notice','* * * * *','select app.kick_staff_line_notice();');
notify pgrst,'reload schema';
