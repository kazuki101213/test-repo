-- 2026-12-29 ユーザー指示：請求書の承認金額の連絡も、担当者のグループへ送る（1か所だけ）。グループがない担当者は個別のまま。
alter table app.invoice_approval_line_outbox add column sent_to text check (sent_to ~ '^[UC][0-9a-f]{32}$'),
  add column group_refused boolean not null default false;
create trigger reset_line_destination before update of retry_key on app.invoice_approval_line_outbox
  for each row when (new.retry_key is distinct from old.retry_key) execute function app.reset_line_destination();

create or replace function app.line_destination(p_kind text, p_id uuid, p_lease uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('sentTo',o.sent_to,'user',l.line_user_id,'group',g.group_id)
  from (
    select sent_to,group_refused,link_id from app.delivery_line_outbox
      where p_kind='shipment' and id=p_id and lease=p_lease and state='sending'
    union all
    select sent_to,group_refused,link_id from app.staff_line_notice_outbox
      where p_kind='notice' and id=p_id and lease=p_lease and state='sending'
    union all
    select sent_to,group_refused,link_id from app.invoice_approval_line_outbox
      where p_kind='invoice' and invoice_id=p_id and lease=p_lease and state='sending'
  ) o
  join app.delivery_line_links l on l.id=o.link_id and not l.blocked
  left join app.line_groups g on g.staff_id=l.staff_id and g.left_at is null and not o.group_refused;
$$;

create or replace function app.fix_line_destination(p_kind text, p_id uuid, p_lease uuid, p_to text) returns text
language plpgsql security definer set search_path='' as $$
declare v jsonb := app.line_destination(p_kind,p_id,p_lease); v_to text;
begin
  if v is null then return null; end if;
  if v->>'sentTo' is not null then return v->>'sentTo'; end if;
  if p_to is null or p_to not in (v->>'user', coalesce(v->>'group', v->>'user')) then return null; end if;
  if p_kind='shipment' then
    update app.delivery_line_outbox set sent_to=p_to where id=p_id and lease=p_lease and state='sending' returning sent_to into v_to;
  elsif p_kind='notice' then
    update app.staff_line_notice_outbox set sent_to=p_to where id=p_id and lease=p_lease and state='sending' returning sent_to into v_to;
  elsif p_kind='invoice' then
    update app.invoice_approval_line_outbox set sent_to=p_to where invoice_id=p_id and lease=p_lease and state='sending' returning sent_to into v_to;
  end if;
  return v_to;
end $$;

create or replace function app.refuse_line_group(p_kind text, p_id uuid, p_lease uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare v_key uuid;
begin
  if p_kind='shipment' then
    update app.delivery_line_outbox set line_retry_key=gen_random_uuid(),group_refused=true
      where id=p_id and lease=p_lease and state='sending' and sent_to like 'C%' returning line_retry_key into v_key;
  elsif p_kind='notice' then
    update app.staff_line_notice_outbox set retry_key=gen_random_uuid(),group_refused=true
      where id=p_id and lease=p_lease and state='sending' and sent_to like 'C%' returning retry_key into v_key;
  elsif p_kind='invoice' then
    update app.invoice_approval_line_outbox set retry_key=gen_random_uuid(),group_refused=true
      where invoice_id=p_id and lease=p_lease and state='sending' and sent_to like 'C%' returning retry_key into v_key;
  end if;
  return v_key;
end $$;
