-- 2026-12-06 ユーザー指示：請求書確認の「公式LINE」カードで、承認のLINE（2通目：作業が止まっている品物）の文を変えられるようにする。
-- 管理者が文を直したときだけ、承認ボタンを押した直後（承認の直前）にその文を控えに置き、承認の時点でその文を送る。
-- 直していないときは控えを消し、今までどおり承認した時点で作った一覧を送る。
-- 控えは請求書の版ごと。請求書を保存し直して版が変わった控えは使わない（古い内容を送らないため）。

create table app.invoice_approval_line_drafts (
  invoice_id uuid primary key references app.delivery_invoices(id) on delete cascade,
  invoice_version integer not null,
  stalled_text text not null check (char_length(btrim(stalled_text)) > 0 and char_length(stalled_text) <= 4800),
  updated_by uuid references app.staff(id),
  updated_at timestamptz not null default now()
);
alter table app.invoice_approval_line_drafts enable row level security;
revoke all on app.invoice_approval_line_drafts from public, anon, authenticated;

-- 管理者だけ。p_text が null なら控えを消す（作った文をそのまま送る）。
create function app.save_invoice_approval_line_text(p_invoice uuid, p_version integer, p_text text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  inv record;
begin
  if auth.uid() is null or not (select app.is_admin())
     or not exists(select 1 from app.staff a where a.id = app.current_staff_id() and a.is_active) then
    raise exception '公式LINEの文を変えられるのは管理者だけです' using errcode = '42501';
  end if;
  select i.id, i.version into inv from app.delivery_invoices i where i.id = p_invoice for update;
  if not found then raise exception '請求書が見つかりません'; end if;
  if exists(select 1 from app.delivery_invoice_approvals a where a.invoice_id = p_invoice) then
    raise exception 'この請求書はすでに承認されています';
  end if;
  if inv.version <> p_version then
    raise exception '請求書がほかで更新されました。開き直してください';
  end if;
  if p_text is null then
    delete from app.invoice_approval_line_drafts where invoice_id = p_invoice;
    return;
  end if;
  if char_length(btrim(p_text)) = 0 then raise exception '公式LINEの文が空です'; end if;
  if char_length(p_text) > 4800 then raise exception '公式LINEの文は4,800字までです'; end if;
  insert into app.invoice_approval_line_drafts(invoice_id, invoice_version, stalled_text, updated_by)
  values (p_invoice, p_version, p_text, app.current_staff_id())
  on conflict (invoice_id) do update
    set invoice_version = excluded.invoice_version, stalled_text = excluded.stalled_text,
        updated_by = excluded.updated_by, updated_at = now();
end $$;
revoke all on function app.save_invoice_approval_line_text(uuid, integer, text) from public, anon;
grant execute on function app.save_invoice_approval_line_text(uuid, integer, text) to authenticated;

-- 承認の時点：同じ版の控えがあればその文、なければ今までどおり作った一覧。
create or replace function app.capture_invoice_approval_line() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into app.invoice_approval_line_outbox(invoice_id,staff_id,invoice_version,billing_month,total,staff_name,link_id,stalled_text)
  select i.id,i.staff_id,i.version,i.billing_month,i.total,s.name,l.id,
    coalesce((select d.stalled_text from app.invoice_approval_line_drafts d
               where d.invoice_id=i.id and d.invoice_version=i.version),
             app.stalled_items_text(i.staff_id))
  from app.delivery_invoices i
  join app.staff s on s.id=i.staff_id
  join app.expenses e on e.id=new.expense_id and e.staff_id=i.staff_id
    and e.amount=i.total and e.category='外注費' and e.memo='納品請求書 '||i.id::text
  left join app.delivery_line_links l on l.staff_id=i.staff_id and not l.blocked
  where i.id=new.invoice_id and i.total>0
  on conflict do nothing;
  return new;
end $$;

notify pgrst, 'reload schema';
