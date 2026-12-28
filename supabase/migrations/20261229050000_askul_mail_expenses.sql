-- 2026-12-29 ユーザー指示：アスクルの購入を、サイトにログインせずに注文・発送のメールから経費へ入れる。
-- これまではDELLのChromeでCSVを取っていたが、アスクルの画面は数時間で再入力を求めるため、週1回の取り込みが止まっていた。
-- Gmailの Apps Script（tools/gmail-askul/Code.gs）→ Edge関数 askul-mail → 下の関数。
-- 決まりはCSV取り込みと同じ：日付＝出荷日、区分＝変動費、支払い＝セゾンカード、短い名前、担当者＝注文者（無ければ住所）。
-- 1回の購入は1回だけ：
--   ・メールは納品書番号ごとに1回だけ経費にする。
--   ・同じ納品書番号の明細がCSVから入っていれば（消したものも含めて）、メールからは入れない。
--   ・メールから入れた納品書番号の明細は、後からCSVを取り込んでも入らない（expenses の insert トリガー）。
-- CSVの行番号は、セット品が2行ぶん数えられるなどメールからは決まらないので、納品書番号ごとに見る。

create table app.askul_mail_orders (
  order_key text primary key check (order_key ~ '^[A-Z0-9]{6,40}$'),
  order_no text not null check (order_no ~ '^[0-9]{6,30}$'),
  ordered_at timestamptz not null,
  fee integer not null check (fee between 0 and 100000),
  staff_id uuid references app.staff(id) on delete set null,
  lines jsonb not null check (jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) between 1 and 200),
  source_id text not null,
  received_at timestamptz not null,
  created_at timestamptz not null default now()
);
create table app.askul_mail_shipments (
  note_no text primary key check (note_no ~ '^[A-Z0-9-]{4,40}$'),
  order_key text not null check (order_key ~ '^[A-Z0-9]{6,40}$'),
  shipped_on date not null,
  lines jsonb not null check (jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) between 1 and 200),
  -- waiting＝まだ／imported＝メールから経費に入れた／csv＝CSVから入っていた／problem＝人が確かめる
  state text not null default 'waiting' check (state in ('waiting', 'imported', 'csv', 'problem')),
  problem text,
  source_id text not null,
  received_at timestamptz not null,
  created_at timestamptz not null default now(),
  done_at timestamptz
);
create index askul_mail_shipments_order_idx on app.askul_mail_shipments (order_key);
create table app.askul_mail_expenses (
  expense_id uuid primary key references app.expenses(id) on delete cascade,
  note_no text not null references app.askul_mail_shipments(note_no),
  order_key text not null,
  is_fee boolean not null default false
);
create index askul_mail_expenses_note_idx on app.askul_mail_expenses (note_no);
create unique index askul_mail_expenses_one_fee on app.askul_mail_expenses (order_key) where is_fee;
create table app.askul_mail_status (
  only_row boolean primary key default true check (only_row),
  last_run_at timestamptz not null
);
alter table app.askul_mail_orders enable row level security;
alter table app.askul_mail_shipments enable row level security;
alter table app.askul_mail_expenses enable row level security;
alter table app.askul_mail_status enable row level security;
revoke all on app.askul_mail_orders, app.askul_mail_shipments, app.askul_mail_expenses, app.askul_mail_status
  from public, anon, authenticated;

-- 合言葉は、同じGmailで動いているカード請求メールの取り込みと同じもの。
create function app.assert_askul_mail_token(p_token text)
returns void language plpgsql stable security definer set search_path = '' as $$
declare v_secret text;
begin
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'card_bill_ingest_token' limit 1;
  if v_secret is null or p_token is null or p_token <> v_secret then
    raise exception '合言葉が違います' using errcode = '42501';
  end if;
end $$;
revoke all on function app.assert_askul_mail_token(text) from public, anon, authenticated;

-- 経費の memo（「アスクル 納品書番号/行」）から納品書番号を取り出す。
create function app.askul_note_of(p_memo text)
returns text language sql immutable set search_path = '' as $$
  select substring(p_memo from '^アスクル ([A-Z0-9-]+)/')
$$;
revoke all on function app.askul_note_of(text) from public, anon, authenticated;

-- 合言葉を確かめ、Apps Script が1回分を終えた時刻を残す（止まったら check_askul_mail_health が知らせる）。
create function app.askul_mail_seen(p_token text, p_run_finished boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform app.assert_askul_mail_token(p_token);
  if p_run_finished then
    insert into app.askul_mail_status (last_run_at) values (now())
    on conflict (only_row) do update set last_run_at = excluded.last_run_at;
  end if;
end $$;

-- 担当者の照合に使う、有効な担当者の名前と請求書の住所（service_role は請求書の表を直接は読めない）。
create function app.askul_mail_people(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.assert_askul_mail_token(p_token);
  return jsonb_build_object(
    'staff', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'code', code, 'name', name)) from app.staff where is_active), '[]'::jsonb),
    'profiles', coalesce((select jsonb_agg(jsonb_build_object('staff_id', p.staff_id, 'address', p.details->>'address'))
      from app.delivery_invoice_profiles p join app.staff on staff.id = p.staff_id and staff.is_active
      where nullif(btrim(p.details->>'address'), '') is not null), '[]'::jsonb));
end $$;

create function app.record_askul_mail(
  p_token text, p_source_id text, p_kind text, p_subject text, p_received_at timestamptz, p_data jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v_order jsonb;
begin
  perform app.assert_askul_mail_token(p_token);
  if p_source_id is null or length(p_source_id) not between 1 and 200
     or p_subject is null or length(p_subject) not between 1 and 300
     or p_received_at is null or p_received_at not between now() - interval '120 days' and now() + interval '1 day'
     or p_kind is null or p_kind not in ('order', 'shipment', 'attention', 'unreadable') then
    raise exception 'アスクルのメールの形が違います' using errcode = '22023';
  end if;
  -- 合言葉が漏れても際限なく増えないように、直近1日で200件まで
  perform pg_advisory_xact_lock(hashtext('app.askul_mail'));
  if (select count(*) from app.askul_mail_orders where created_at > now() - interval '1 day')
     + (select count(*) from app.askul_mail_shipments where created_at > now() - interval '1 day') >= 200 then
    raise exception 'アスクルのメールが多すぎます' using errcode = '54000';
  end if;
  if p_kind = 'order' then
    for v_order in select value from jsonb_array_elements(p_data) loop
      insert into app.askul_mail_orders (order_key, order_no, ordered_at, fee, staff_id, lines, source_id, received_at)
      values (v_order->>'order_key', v_order->>'order_no', (v_order->>'ordered_at')::timestamptz, (v_order->>'fee')::integer,
              (v_order->>'staff_id')::uuid, v_order->'lines', p_source_id, p_received_at)
      on conflict (order_key) do nothing;
    end loop;
  elsif p_kind = 'shipment' then
    if (p_data->>'shipped_on')::date not between (p_received_at at time zone 'Asia/Tokyo')::date - 31 and (p_received_at at time zone 'Asia/Tokyo')::date then
      raise exception 'アスクルの出荷日が違います' using errcode = '22023';
    end if;
    insert into app.askul_mail_shipments (note_no, order_key, shipped_on, lines, source_id, received_at)
    values (p_data->>'note_no', p_data->>'order_key', (p_data->>'shipped_on')::date, p_data->'lines', p_source_id, p_received_at)
    on conflict (note_no) do nothing;
  else
    perform app.record_sale_notice(jsonb_build_array('askul-mail', p_kind, p_source_id)::text, null,
      left(case p_kind
        when 'attention' then 'アスクルから取消・返品などのメールが来ています。経費を直す必要がないか確かめてください：'
        else 'アスクルのメールを読めず、経費に入れられませんでした。メールを見て経費を登録してください：' end || p_subject, 250));
  end if;
end $$;

-- 注文と発送がそろい、まだ経費にしていないもの。先に、CSVから入っていたものを済みにする。
create function app.pending_askul_shipments(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform app.assert_askul_mail_token(p_token);
  perform app.settle_askul_csv_shipments();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'note_no', s.note_no, 'lines', s.lines,
      'shipped_before', coalesce((
        select jsonb_object_agg(code, quantity) from (
          select line->>'code' code, sum((line->>'quantity')::integer) quantity
          from app.askul_mail_shipments other, jsonb_array_elements(other.lines) line
          where other.order_key = s.order_key and other.note_no <> s.note_no and other.state in ('imported', 'csv')
          group by 1) before), '{}'::jsonb),
      'order', to_jsonb(o) - 'source_id' - 'received_at' - 'created_at')
      order by s.received_at, s.note_no)
    from app.askul_mail_shipments s join app.askul_mail_orders o using (order_key)
    where s.state = 'waiting'), '[]'::jsonb);
end $$;

create function app.settle_askul_csv_shipments()
returns void language sql security definer set search_path = '' as $$
  update app.askul_mail_shipments s set state = 'csv', done_at = now(), problem = null
  where s.state in ('waiting', 'problem')
    and exists (select 1 from app.expenses e where e.memo like 'アスクル %' and app.askul_note_of(e.memo) = s.note_no)
$$;
revoke all on function app.settle_askul_csv_shipments() from public, anon, authenticated;

create function app.import_askul_shipment(p_token text, p_note_no text, p_rows jsonb, p_problem text)
returns integer language plpgsql security definer set search_path = '' as $$
declare s app.askul_mail_shipments; v_card uuid; v_row jsonb; v_id uuid; v_fee boolean; v_count integer := 0;
begin
  perform app.assert_askul_mail_token(p_token);
  -- CSVの取り込み（下のトリガー）と同時に動いても、どちらか1回だけにする
  perform pg_advisory_xact_lock(hashtext('app.askul_expense_import'));
  perform app.settle_askul_csv_shipments();
  select * into s from app.askul_mail_shipments where note_no = p_note_no for update;
  if s.note_no is null or s.state <> 'waiting' then return 0; end if;
  if p_problem is not null or p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) not between 1 and 201 then
    update app.askul_mail_shipments set state = 'problem', problem = left(coalesce(p_problem, '経費の形が違います'), 200), done_at = now()
    where note_no = p_note_no;
    perform app.record_sale_notice(jsonb_build_array('askul-mail', 'problem', p_note_no)::text, null,
      left('アスクルの納品書番号 ' || p_note_no || ' を経費に入れられませんでした：' || coalesce(p_problem, '経費の形が違います'), 250));
    return 0;
  end if;
  select id into v_card from app.payment_cards where name = 'セゾンカード' and is_active;
  if v_card is null then raise exception '支払い方法「セゾンカード」が見つかりません' using errcode = 'P0002'; end if;

  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_fee := v_row->>'key' = '送料';
    if v_row->>'key' is null or nullif(btrim(v_row->>'name'), '') is null
       or (v_row->>'amount')::bigint is null or (v_row->>'amount')::bigint not between 0 and 10000000
       or not v_fee and (v_row->>'askul_quantity')::integer is null then
      raise exception 'アスクルの経費の形が違います' using errcode = '22023';
    end if;
    -- 配送料は1つの注文に1回だけ。分かれて発送されたときは、先に入れた発送に付いている（CSVから入った分も見る）。
    if v_fee and (exists (select 1 from app.askul_mail_expenses where order_key = s.order_key and is_fee)
      or exists (select 1 from app.expenses e join app.askul_mail_shipments other on other.note_no = app.askul_note_of(e.memo)
                 where e.memo like 'アスクル %' and other.order_key = s.order_key and e.name ~ '運賃|送料|配送料')) then
      continue;
    end if;
    v_id := md5(jsonb_build_array('askul-mail-v1', p_note_no, v_row->>'key')::text)::uuid;
    insert into app.expenses (id, incurred_on, category, name, amount, card_id, staff_id, memo, askul_item, askul_quantity)
    values (v_id, s.shipped_on, '変動費', left(v_row->>'name', 200), (v_row->>'amount')::bigint, v_card,
            (v_row->>'staff_id')::uuid, 'アスクル ' || p_note_no || '/' || (v_row->>'key'),
            v_row->>'askul_item', (v_row->>'askul_quantity')::integer);
    insert into app.askul_mail_expenses (expense_id, note_no, order_key, is_fee) values (v_id, p_note_no, s.order_key, v_fee);
    v_count := v_count + 1;
  end loop;
  update app.askul_mail_shipments set state = 'imported', done_at = now() where note_no = p_note_no;
  return v_count;
end $$;

-- メールから入れた納品書番号の明細を、CSVの取り込みがもう一度入れないようにする（入れずに飛ばす＝画面では「登録済み」に数える）。
create function app.skip_askul_csv_after_mail()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_note text := app.askul_note_of(new.memo);
begin
  if v_note is null then return new; end if;
  perform pg_advisory_xact_lock(hashtext('app.askul_expense_import'));
  if exists (select 1 from app.askul_mail_shipments where note_no = v_note and state = 'imported') then return null; end if;
  -- 分かれて発送された注文で、配送料だけ先にメールから入っているとき
  if new.askul_item is null and new.name ~ '運賃|送料|配送料' and exists (
    select 1 from app.askul_mail_shipments s join app.askul_mail_expenses e on e.order_key = s.order_key and e.is_fee
    where s.note_no = v_note) then
    return null;
  end if;
  return new;
end $$;
revoke all on function app.skip_askul_csv_after_mail() from public, anon, authenticated;
create trigger expenses_skip_askul_csv_after_mail before insert on app.expenses
  for each row when (new.memo like 'アスクル %') execute function app.skip_askul_csv_after_mail();

-- 1日1回：取りこぼしと停止を知らせる（同じものは1回だけ）。
create function app.check_askul_mail_health()
returns integer language plpgsql security definer set search_path = '' as $$
declare r record; v_sent integer := 0; v_last timestamptz;
begin
  perform app.settle_askul_csv_shipments();
  select last_run_at into v_last from app.askul_mail_status;
  if v_last < now() - interval '2 days' then
    if app.record_sale_notice(jsonb_build_array('askul-mail', 'stopped', v_last)::text, null,
      'アスクルのメールを経費に入れる仕組みが止まっています（最後 ' || to_char(v_last at time zone 'Asia/Tokyo', 'MM/DD HH24:MI') || '）。Gmailの Apps Script を確かめてください。') then
      v_sent := v_sent + 1;
    end if;
  end if;
  for r in select note_no, shipped_on from app.askul_mail_shipments where state = 'waiting' and created_at < now() - interval '1 day' loop
    if app.record_sale_notice(jsonb_build_array('askul-mail', 'waiting', r.note_no)::text, null,
      'アスクルの納品書番号 ' || r.note_no || '（' || to_char(r.shipped_on, 'MM/DD') || '発送）が経費に入っていません。注文メールが見つからないなど、金額が分かりません。') then
      v_sent := v_sent + 1;
    end if;
  end loop;
  for r in
    select o.order_key, o.order_no, o.ordered_at from app.askul_mail_orders o
    where o.received_at < now() - interval '10 days' and exists (
      select 1 from (
        select line->>'code' code, sum((line->>'quantity')::integer) quantity from jsonb_array_elements(o.lines) line group by 1) ordered
      where ordered.quantity > coalesce((
        select sum((line->>'quantity')::integer) from app.askul_mail_shipments s, jsonb_array_elements(s.lines) line
        where s.order_key = o.order_key and line->>'code' = ordered.code), 0))
  loop
    if app.record_sale_notice(jsonb_build_array('askul-mail', 'unshipped', r.order_key)::text, null,
      'アスクルの' || to_char(r.ordered_at at time zone 'Asia/Tokyo', 'MM/DD') || 'の注文（' || r.order_no || '）で、発送のメールが10日たっても来ていない商品があります。届いていれば経費を登録し、取り消したなら何もしなくて大丈夫です。') then
      v_sent := v_sent + 1;
    end if;
  end loop;
  return v_sent;
end $$;

revoke all on function app.askul_mail_seen(text, boolean), app.askul_mail_people(text), app.record_askul_mail(text, text, text, text, timestamptz, jsonb),
  app.pending_askul_shipments(text), app.import_askul_shipment(text, text, jsonb, text), app.check_askul_mail_health()
  from public, anon, authenticated;
grant execute on function app.askul_mail_seen(text, boolean), app.askul_mail_people(text), app.record_askul_mail(text, text, text, text, timestamptz, jsonb),
  app.pending_askul_shipments(text), app.import_askul_shipment(text, text, jsonb, text) to service_role;

select cron.schedule('askul-mail-health', '20 1 * * *', $job$ select app.check_askul_mail_health(); $job$);
notify pgrst, 'reload schema';
