-- 2026-12-18 ユーザー指示：出品の説明文を作るとき、仕入担当者からのコメントも見る（説明文についての書き方に限らない）。
-- Edge Function listing-memo-notes が Gemini でコメントから購入者向けの文を作り、ここに商品ごとに1行だけ保存する。
-- コメントが変わらなければ同じ結果を使い回す（Geminiを何度も呼ばない）。
create table app.listing_memo_notes (
 item_id uuid primary key references app.items(id) on delete cascade,
 memo_hash text not null check (memo_hash ~ '^[0-9a-f]{64}$'),
 lines jsonb not null default '[]'::jsonb check (jsonb_typeof(lines)='array'),
 previous jsonb not null default '[]'::jsonb check (jsonb_typeof(previous)='array'),
 claim_id uuid not null default gen_random_uuid(),
 actor_id uuid not null references auth.users(id),
 state text not null check (state in ('pending','ready','failed')),
 attempted_at timestamptz not null default now()
);
alter table app.listing_memo_notes enable row level security;
revoke all on app.listing_memo_notes from public,anon,authenticated;
grant select,insert,update on app.listing_memo_notes to service_role;

create table app.listing_memo_attempts (
 claim_id uuid primary key,
 actor_id uuid not null references auth.users(id),
 attempted_at timestamptz not null default now()
);
alter table app.listing_memo_attempts enable row level security;
revoke all on app.listing_memo_attempts from public,anon,authenticated;
grant select,insert,delete on app.listing_memo_attempts to service_role;
create index listing_memo_attempts_time on app.listing_memo_attempts(attempted_at);

-- Edge Function だけが呼ぶ（ログインと担当の確認のあと）。同じコメントは使い回し、回数の上限を守る。
create function app.claim_listing_memo_notes(p_item uuid,p_hash text,p_actor uuid)
returns jsonb language plpgsql security invoker set search_path=app,pg_temp as $$
declare row app.listing_memo_notes; token uuid; old_lines jsonb;
begin
 perform pg_advisory_xact_lock(hashtext('app.listing_memo_notes'));
 select * into row from app.listing_memo_notes where item_id=p_item;
 if row.memo_hash=p_hash and row.state='ready' then
   return jsonb_build_object('lines',row.lines,'previous',row.previous,'cached',true);
 end if;
 if row.memo_hash=p_hash and row.state='pending' and row.attempted_at>now()-interval '45 seconds' then
   return jsonb_build_object('wait',true);
 end if;
 if (select count(*) from app.listing_memo_attempts where attempted_at>now()-interval '1 hour' and actor_id=p_actor)>=30
 or (select count(*) from app.listing_memo_attempts where attempted_at>now()-interval '1 day')>=300 then
   return jsonb_build_object('limited',true);
 end if;
 -- 前のコメントから作った文（コメントを書き直したとき、説明文から古い文を外すために返す）
 old_lines:=case when row.state='ready' and row.memo_hash<>p_hash then row.lines else coalesce(row.previous,'[]'::jsonb) end;
 token:=gen_random_uuid();
 delete from app.listing_memo_attempts where attempted_at<now()-interval '30 days';
 insert into app.listing_memo_attempts(claim_id,actor_id) values(token,p_actor);
 insert into app.listing_memo_notes(item_id,memo_hash,actor_id,state,claim_id,previous)
 values(p_item,p_hash,p_actor,'pending',token,coalesce(old_lines,'[]'::jsonb))
 on conflict(item_id) do update set memo_hash=p_hash,actor_id=p_actor,state='pending',claim_id=token,attempted_at=now(),previous=coalesce(old_lines,'[]'::jsonb);
 return jsonb_build_object('claim',token,'previous',coalesce(old_lines,'[]'::jsonb));
end $$;
revoke all on function app.claim_listing_memo_notes(uuid,text,uuid) from public,anon,authenticated;
grant execute on function app.claim_listing_memo_notes(uuid,text,uuid) to service_role;
