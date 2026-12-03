-- 2026-12-03 ユーザー指示：届いた請求書の領収書写真をGeminiで読み、金額と送料（着払い・クリックポスト）を自動で照合する。
-- 読み取り結果だけを保存し、一致・要確認の判定はEdge関数の決まりで毎回出す（入力を直しても読み直さない）。
-- 承認・却下は自動でしない。管理者が承認画面で結果を見て、今までどおり承認ボタンを押す。
create table app.invoice_receipt_ai_reads (
 receipt_id uuid primary key references app.invoice_receipts(id) on delete cascade,
 fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
 state text not null check (state in ('pending','ready','failed')),
 reading jsonb,
 model text not null default '',
 claim_id uuid not null default gen_random_uuid(),
 actor_id uuid not null references auth.users(id),
 attempted_at timestamptz not null default now()
);
alter table app.invoice_receipt_ai_reads enable row level security;
revoke all on app.invoice_receipt_ai_reads from public,anon,authenticated;
grant select,insert,update on app.invoice_receipt_ai_reads to service_role;
create index invoice_receipt_ai_reads_attempted on app.invoice_receipt_ai_reads(attempted_at);

-- Edge関数（service_role）だけが呼ぶ。同じ写真は1回だけ読み、読み中の重複と1日の上限を止める。
create function app.claim_invoice_receipt_ai_read(p_receipt uuid,p_fingerprint text,p_actor uuid)
returns jsonb language plpgsql security invoker set search_path=app,pg_temp as $$
declare row app.invoice_receipt_ai_reads; token uuid;
begin
 perform pg_advisory_xact_lock(hashtext('app.invoice_receipt_ai_reads'));
 select * into row from app.invoice_receipt_ai_reads where receipt_id=p_receipt;
 if row.fingerprint=p_fingerprint and row.state='ready' then return jsonb_build_object('cached',true,'reading',row.reading); end if;
 if row.fingerprint=p_fingerprint and row.state='pending' and row.attempted_at>now()-interval '2 minutes' then return jsonb_build_object('wait',true); end if;
 if row.fingerprint=p_fingerprint and row.state='failed' and row.attempted_at>now()-interval '1 minute' then return jsonb_build_object('wait',true); end if;
 if (select count(*) from app.invoice_receipt_ai_reads where attempted_at>now()-interval '1 day')>=300 then
   return jsonb_build_object('limited',true);
 end if;
 token:=gen_random_uuid();
 insert into app.invoice_receipt_ai_reads(receipt_id,fingerprint,state,reading,actor_id,claim_id)
 values(p_receipt,p_fingerprint,'pending',null,p_actor,token)
 on conflict(receipt_id) do update set fingerprint=p_fingerprint,state='pending',reading=null,actor_id=p_actor,claim_id=token,attempted_at=now();
 return jsonb_build_object('claim',token);
end $$;
revoke all on function app.claim_invoice_receipt_ai_read(uuid,text,uuid) from public,anon,authenticated;
grant execute on function app.claim_invoice_receipt_ai_read(uuid,text,uuid) to service_role;

-- Edge関数（service_role）が領収書の一覧を読むため。書き込みは許さない。
grant select on app.invoice_receipts to service_role;
