-- 2026-12-13 ユーザー指示：Amazonの購入者から連絡があったら、管理アプリに通知し、管理者のやることリストに足す。
-- SP-APIには購入者メッセージを読む機能が無いので、Amazonの通知メールが届くGmailで Google Apps Script を数分おきに動かし、
-- Edge関数 amazon-buyer-message に送る。Edge関数は誰でも呼べるので、vault の buyer_message_ingest_token と同じ合言葉が無いと受け付けない。
-- 1通のメール（Gmailのメッセージid）は1回だけ記録する。注文番号が分かれば、その注文の在庫（SKU・番号）を結び付ける。
create table if not exists app.buyer_messages (
  id uuid primary key default gen_random_uuid(),
  source_id text not null unique check (char_length(source_id) between 1 and 200),
  account_label text check (char_length(account_label) <= 40),
  buyer_name text check (char_length(buyer_name) <= 100),
  subject text check (char_length(subject) <= 300),
  message text check (char_length(message) <= 4000),
  order_id text check (order_id ~ '^\d{3}-\d{7}-\d{7}$'),
  asin text check (char_length(asin) <= 20),
  item_id uuid references app.items(id) on delete set null,
  sku text check (char_length(sku) <= 100),
  received_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp(),
  resolved_at timestamptz,
  resolved_by uuid references app.staff(id) on delete set null
);
create index if not exists buyer_messages_open_idx on app.buyer_messages(received_at) where resolved_at is null;
alter table app.buyer_messages enable row level security;
revoke all on app.buyer_messages from public, anon, authenticated;
grant all on app.buyer_messages to service_role;
-- 管理アプリは read_resource_snapshot（呼び出した人の権限で読む）で読むので、有効な管理者だけ読めるようにする（Codex指摘）
grant select on app.buyer_messages to authenticated;
drop policy if exists buyer_messages_admin_read on app.buyer_messages;
create policy buyer_messages_admin_read on app.buyer_messages for select to authenticated
  using (app.is_admin() and exists (select 1 from app.staff where id = app.current_staff_id() and is_active));

create or replace function app.record_buyer_message(
  p_token text, p_source_id text, p_account_label text, p_buyer_name text, p_subject text, p_message text,
  p_order_id text, p_asin text, p_received_at timestamptz)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_secret text; v_id uuid; v_item uuid; v_sku text; v_order text; v_asin text;
begin
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'buyer_message_ingest_token' limit 1;
  if v_secret is null or p_token is null or p_token <> v_secret then
    raise exception '合言葉が違います' using errcode = '42501';
  end if;
  if p_source_id is null or char_length(p_source_id) not between 1 and 200 or p_received_at is null then
    raise exception '購入者メッセージの形が違います';
  end if;
  -- 合言葉が漏れても際限なく増えないように、直近1日で200件まで
  perform pg_advisory_xact_lock(hashtext('app.buyer_messages.new'));
  if not exists (select 1 from app.buyer_messages where source_id = p_source_id)
     and (select count(*) from app.buyer_messages where created_at > now() - interval '1 day') >= 200 then
    raise exception '購入者メッセージが多すぎます';
  end if;
  v_order := case when p_order_id ~ '^\d{3}-\d{7}-\d{7}$' then p_order_id end;
  v_asin := case when p_asin ~ '^[A-Z0-9]{10}$' then p_asin end;
  if v_order is not null then
    -- 1つの注文に商品が複数あるときは、メールのASINと合う商品だけを結ぶ。決められなければ結ばない（別の商品を出さない。Codex指摘）
    with x as (
      select distinct b->>'sku' sku, b->>'asin' asin from app.amazon_payment_transactions t, jsonb_array_elements(coalesce(t.item_breakdowns, '[]'::jsonb)) b
       where t.order_id = v_order and coalesce(b->>'sku', '') <> ''
      union
      select h.sku, h.asin from app.amazon_order_history h where h.order_id = v_order and coalesce(h.sku, '') <> ''
    ), pick as (
      select distinct sku from x where v_asin is null or x.asin = v_asin
    )
    select case when (select count(*) from pick) = 1 then (select sku from pick) end into v_sku;
    if v_sku is not null then
      select i.id into v_item from app.items i where i.sku = v_sku order by i.parent_item_id nulls first, i.created_at desc limit 1;
    end if;
  end if;
  insert into app.buyer_messages (source_id, account_label, buyer_name, subject, message, order_id, asin, item_id, sku, received_at)
  values (p_source_id, left(nullif(btrim(p_account_label), ''), 40), left(nullif(btrim(p_buyer_name), ''), 100),
          left(p_subject, 300), left(p_message, 4000), v_order, v_asin, v_item, left(v_sku, 100), p_received_at)
  on conflict (source_id) do nothing
  returning id into v_id;
  if v_id is not null then
    perform app.enqueue_admin_push('buyer_message', v_id, v_item, null, null, null, p_received_at);
  end if;
  return v_id;
end $$;
revoke all on function app.record_buyer_message(text, text, text, text, text, text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function app.record_buyer_message(text, text, text, text, text, text, text, text, timestamptz) to service_role;

create or replace function app.complete_buyer_message(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not app.is_admin() or not exists (select 1 from app.staff where id = app.current_staff_id() and is_active) then
    raise exception '管理者のみ完了できます' using errcode = '42501';
  end if;
  update app.buyer_messages set resolved_at = clock_timestamp(), resolved_by = app.current_staff_id()
   where id = p_id and resolved_at is null;
end $$;
revoke all on function app.complete_buyer_message(uuid) from public, anon;
grant execute on function app.complete_buyer_message(uuid) to authenticated;

alter table app.admin_push_events drop constraint admin_push_events_kind_check;
alter table app.admin_push_events add constraint admin_push_events_kind_check
  check (kind in ('malfunction','action','photo_review','invoice','receipts','packing_photo','malfunction_message','sale','buyer_message'));

do $patch$ declare original text; patched text; begin
  original := pg_get_functiondef('app.read_resource_snapshot(text,jsonb,jsonb)'::regprocedure);
  patched := replace(original, 'case p_resource',
    'if p_resource=''buyer_messages'' and not app.is_admin() then raise exception ''管理者のみ確認できます'' using errcode=''42501'';end if;' || chr(10) ||
    'case p_resource' || chr(10) ||
    'when ''buyer_messages'' then source:=$q$select jsonb_build_object(''id'',m.id,''account_label'',m.account_label,''buyer_name'',m.buyer_name,''message'',m.message,''order_id'',m.order_id,''asin'',coalesce(m.asin,i.asin),''item_id'',m.item_id,''sku'',coalesce(i.sku,m.sku),''lot_seq'',i.lot_seq,''model_no'',(select p.model_no from app.products p where p.id=i.product_id),''deliverer_name'',(select coalesce(s.display_name,s.name) from app.staff s where s.id=i.deliverer_id),''received_at'',m.received_at) d from app.buyer_messages m left join app.items i on i.id=m.item_id where m.resolved_at is null$q$;');
  if patched = original then raise exception 'Buyer message resource anchor missing'; end if;
  execute patched;

  original := pg_get_functiondef('app.claim_admin_push()'::regprocedure);
  patched := replace(original, 'case when e.kind in (''action'',''malfunction_message'',''sale'') then e.source_id end',
    'case when e.kind in (''action'',''malfunction_message'',''sale'',''buyer_message'') then e.source_id end');
  patched := replace(patched, 'case when e.kind = ''sale'' then sale.message else c.task_kind end',
    'case when e.kind = ''sale'' then sale.message when e.kind = ''buyer_message'' then coalesce(bm.buyer_name,''購入者'') else c.task_kind end');
  patched := replace(patched, 'when ''sale'' then sale.id is not null',
    'when ''buyer_message'' then bm.id is not null and bm.resolved_at is null' || chr(10) || '        when ''sale'' then sale.id is not null');
  patched := replace(patched, 'left join app.sale_notices sale on sale.id=e.source_id and e.kind=''sale'';',
    'left join app.sale_notices sale on sale.id=e.source_id and e.kind=''sale''' || chr(10) ||
    '    left join app.buyer_messages bm on bm.id=e.source_id and e.kind=''buyer_message'';');
  if patched = original or position('bm.resolved_at' in patched) = 0 or position('app.buyer_messages bm' in patched) = 0
     or position('''sale'',''buyer_message'') then e.source_id' in patched) = 0 or position('then coalesce(bm.buyer_name' in patched) = 0 then
    raise exception 'Buyer message notification anchor missing';
  end if;
  execute patched;
end $patch$;
notify pgrst, 'reload schema';
