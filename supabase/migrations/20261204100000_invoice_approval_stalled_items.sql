-- 請求書を承認したとき、承認のLINEの2通目として、その担当者の手元で
-- 作業が止まっている品物の一覧を送る（2026-12-04）。
-- 集計の決まりは、2026-11-27に手で作って送った文と同じ：
--   検品中・商品登録前・Amazon返送依頼は3日以上、受取前は5日以上同じ状態のもの。
--   通し番号ごとに1行、型番、通し番号、その状態になってからの日数。
-- 一覧は承認した時点のものを控えて送る。文は必ず4,800字以内で、締めの挨拶まで入る（長いときは「ほか n件」）。
-- この変更より前に承認されて控えのない通知（stalled_textがnull）は、今までどおり1通だけ送る。
-- 承認ボタンを押したときだけ送る。自動では送らない。

create function app.stalled_items_text(p_staff uuid) returns text
language plpgsql stable security definer set search_path='' as $$
declare
  first_event timestamptz;
  section record;
  line record;
  head constant text := 'お疲れさまです。'||E'\n'||'管理アプリで、作業が止まっている品物をまとめました。'||E'\n'||
    'お手数ですが、ご確認のうえ作業をお願いします。'||E'\n'||
    'すでに作業が終わっているものは、アプリの状態の更新をお願いします。';
  foot constant text := E'\n\n'||'よろしくお願いいたします。';
  body text := '';
  shown integer;
  entry text;
begin
  select min(created_at) into first_event from app.inventory_workflow_events;
  for section in
    with cur as (
      select split_part(i.sku,'-',1) as serial, i.status::text as st, i.created_at,
        nullif(trim(p.model_no),'') as model,
        (select max(e.created_at) from app.inventory_workflow_events e
          where e.item_id=i.id and e.to_status=i.status) as ev_at
      from app.items i left join app.products p on p.id=i.product_id
      where i.deliverer_id=p_staff and i.status::text in ('検品中','商品登録前','Amazon返送依頼','受取前')
    ), g as (
      select st, serial,
        coalesce(string_agg(distinct model,'・' order by model),'型番なし') as models,
        floor(extract(epoch from now()-min(coalesce(ev_at,created_at)))/86400)::int as days,
        bool_or(ev_at is null and (first_event is null or created_at<first_event)) as before_data
      from cur group by st, serial
    )
    select st, count(*) as n,
      jsonb_agg(jsonb_build_object('t',models||'、'||serial||'（'||days||'日'||case when before_data then '以上' else '' end||'）')
        order by days desc, serial) as lines
    from g where days >= case when st='受取前' then 5 else 3 end
    group by st
    order by array_position(array['検品中','商品登録前','Amazon返送依頼','受取前'],st)
  loop
    body := body||E'\n\n'||section.st||'（'||section.n||'件）';
    shown := 0;
    for line in select value->>'t' as t from jsonb_array_elements(section.lines) loop
      exit when shown >= 30;
      entry := E'\n　'||left(line.t,100);
      -- LINEの1通は5,000字まで。後ろの区分の見出し・「ほか」の行・締めの挨拶の分を残し、4,600字で止める。
      exit when char_length(head||body||entry||foot) > 4600;
      body := body||entry;
      shown := shown+1;
    end loop;
    if section.n > shown then body := body||E'\n　ほか'||(section.n-shown)||'件'; end if;
  end loop;
  if body='' then return null; end if;
  return head||body||foot;
end $$;

-- 承認の画面で、送る内容を先に見せるため（管理者だけ）。
create function app.invoice_stalled_items_preview(p_staff uuid) returns text
language sql stable security definer set search_path='' as $$
  select app.stalled_items_text(p_staff)
  where auth.uid() is not null and (select app.is_admin())
    and exists(select 1 from app.staff a where a.id=app.current_staff_id() and a.is_active);
$$;

alter table app.invoice_approval_line_outbox add column stalled_text text
  check (stalled_text is null or char_length(stalled_text) <= 4800);

create or replace function app.capture_invoice_approval_line() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into app.invoice_approval_line_outbox(invoice_id,staff_id,invoice_version,billing_month,total,staff_name,link_id,stalled_text)
  select i.id,i.staff_id,i.version,i.billing_month,i.total,s.name,l.id,app.stalled_items_text(i.staff_id)
  from app.delivery_invoices i
  join app.staff s on s.id=i.staff_id
  join app.expenses e on e.id=new.expense_id and e.staff_id=i.staff_id
    and e.amount=i.total and e.category='外注費' and e.memo='納品請求書 '||i.id::text
  left join app.delivery_line_links l on l.staff_id=i.staff_id and not l.blocked
  where i.id=new.invoice_id and i.total>0
  on conflict do nothing;
  return new;
end $$;

drop function app.claim_invoice_approval_line();
create function app.claim_invoice_approval_line()
returns table(invoice_id uuid,lease uuid,retry_key uuid,billing_month text,total bigint,staff_name text,stalled_text text)
language plpgsql security invoker set search_path='' as $$
begin
  update app.invoice_approval_line_outbox o set state='link_changed',lease=null
  where o.state in ('pending','sending') and o.next_attempt_at<=now() and o.link_id is not null
    and not exists(select 1 from app.delivery_line_links l where l.staff_id=o.staff_id and l.id=o.link_id);
  update app.invoice_approval_line_outbox o set state='failed',lease=null
  where o.state in ('pending','sending') and o.next_attempt_at<=now()
    and (o.attempts>=5 or o.first_attempt_at<=now()-interval '23 hours');

  return query with due as (
    select o.invoice_id,l.id as link_id
    from app.invoice_approval_line_outbox o
    join app.delivery_line_links l on l.staff_id=o.staff_id and not l.blocked
      and (o.link_id is null or o.link_id=l.id)
    join app.staff s on s.id=o.staff_id and s.is_active
    join app.delivery_invoices i on i.id=o.invoice_id and i.staff_id=o.staff_id
      and i.billing_month=o.billing_month and i.version=o.invoice_version and i.total=o.total
    where o.state in ('pending','sending') and o.next_attempt_at<=now()
    order by o.next_attempt_at,o.invoice_id limit 3 for update of o skip locked
  ), claimed as (
    update app.invoice_approval_line_outbox o
    set state='sending',link_id=d.link_id,lease=gen_random_uuid(),attempts=o.attempts+1,
      first_attempt_at=coalesce(o.first_attempt_at,now()),next_attempt_at=now()+interval '2 minutes'
    from due d where o.invoice_id=d.invoice_id
    returning o.invoice_id,o.lease,o.retry_key,o.billing_month,o.total,o.staff_name,o.stalled_text
  ) select c.invoice_id,c.lease,c.retry_key,to_char(c.billing_month,'YYYY-MM'),c.total,c.staff_name,c.stalled_text from claimed c;
end $$;

revoke all on function app.stalled_items_text(uuid),app.invoice_stalled_items_preview(uuid),
  app.claim_invoice_approval_line() from public,anon,authenticated;
grant execute on function app.claim_invoice_approval_line() to service_role;
grant execute on function app.invoice_stalled_items_preview(uuid) to authenticated;
notify pgrst,'reload schema';
