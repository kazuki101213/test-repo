-- 2026-12-12 ユーザー指示：動作不良の原因（本体か付属品＝リモコンか）を、納品担当者のコメントの◯×で決める。
--   ◯×で決まらないものだけ Gemini が判断する（Edge関数 malfunction-cause-ai、10分ごと）。
--   受取評価の決まり：本体が原因なら本体の受取評価を送らない。付属品が原因なら付属品の受取評価を送らない（本体は送る）。
-- ◯×の項目：
--   本体＝地上波受信・地上波録画・ディスク開閉・BD再生・DVD再生・初期化
--   リモコン＝リモコン操作・リモコン（全ボタン）発光
-- ルール：本体の項目に×が1つでもあれば「本体」（リモコン発光も×なら「両方」）。
--   本体が動かないとリモコン操作も×になる（例：電源が入らない）ので、「両方」はリモコン自体の発光が×のときだけにする。
--   本体の項目に×が無く、△や「操作不可」も無く、リモコンの項目に×があれば「リモコン」。それ以外は Gemini。

create or replace function app.malfunction_cause_rule(p_comment text)
returns text language sql immutable set search_path = '' as $$
  with lines as (
    -- NFKC で全角のかっこは半角になる。「リモコン（全ボタン）発光」も「リモコン全ボタン発光」と同じに扱う。
    select replace(replace(m[1], '(', ''), ')', '') as item, m[2] as mark
      from regexp_split_to_table(lower(normalize(coalesce(p_comment, ''), NFKC)), '[\n\r]+') line
      cross join lateral regexp_match(btrim(line),
        '^(地上波受信|地上波録画|ディスク開閉|bd再生|dvd再生|初期化|リモコン操作|リモコン\(?全ボタン\)?発光|リモコン発光)\s*[:：]?\s*(.*)$') m
     where m is not null
  ), marks as (
    select item in ('リモコン操作', 'リモコン全ボタン発光', 'リモコン発光') as remote,
           item in ('リモコン全ボタン発光', 'リモコン発光') as light,
           case when mark ~ '^(◯|○|〇|o)' then 'ok'
                when mark ~ '^(×|✕|✖|x)' then 'ng'
                else 'unsure' end as state
      from lines
  ), summary as (
    select count(*) as n,
           coalesce(bool_or(not remote and state = 'ng'), false) as body_ng,
           coalesce(bool_or(not remote and state = 'ok'), false) as body_ok,
           coalesce(bool_or(light and state = 'ng'), false) as light_ng,
           coalesce(bool_or(remote and state = 'ng'), false) as remote_ng,
           coalesce(bool_or(state = 'unsure'), false) as unsure
      from marks
  )
  select case
    when n < 1 then null
    when body_ng and light_ng then 'both'
    when body_ng then 'body'
    -- 「リモコン」は、本体の項目に◯があって本体が動くと分かるときだけ（リモコンの項目しか無いものは Gemini）。
    when remote_ng and body_ok and not unsure then 'remote'
    else null
  end from summary
$$;
revoke all on function app.malfunction_cause_rule(text) from public, anon;
grant execute on function app.malfunction_cause_rule(text) to authenticated, service_role;

create table if not exists app.malfunction_cause_judgments (
  item_id uuid primary key references app.items(id) on delete cascade,
  reported_at timestamptz not null,
  comment_md5 text not null check (comment_md5 ~ '^[0-9a-f]{32}$'),
  cause text not null check (cause in ('body', 'remote', 'both', 'unclear')),
  reason text not null default '' check (char_length(reason) <= 300),
  source text not null check (source in ('gemini', 'manual')),
  judged_at timestamptz not null default now()
);
alter table app.malfunction_cause_judgments enable row level security;
revoke all on app.malfunction_cause_judgments from public, anon, authenticated;
grant select on app.malfunction_cause_judgments to authenticated;
drop policy if exists malfunction_cause_judgments_admin_read on app.malfunction_cause_judgments;
create policy malfunction_cause_judgments_admin_read on app.malfunction_cause_judgments
  for select to authenticated using ((select app.is_admin()));

-- その商品の動作不良の原因。null＝動作不良の報告なし、'pending'＝まだ判断していない（Gemini待ち）。
create or replace function app.item_malfunction_cause(p_item app.items)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when (p_item).malfunction_reported_at is null then null
    else coalesce(
      app.malfunction_cause_rule((p_item).malfunction_comment),
      (select j.cause from app.malfunction_cause_judgments j
        where j.item_id = (p_item).id and j.reported_at = (p_item).malfunction_reported_at
          and j.comment_md5 = md5(coalesce((p_item).malfunction_comment, ''))),
      'pending')
  end
$$;
revoke all on function app.item_malfunction_cause(app.items) from public, anon;
grant execute on function app.item_malfunction_cause(app.items) to authenticated, service_role;

-- Edge関数 malfunction-cause-ai：◯×で決まらず、まだ判断していない動作不良（古い順。期間で切らない＝判断待ちのまま残さない）。
create or replace function app.malfunction_cause_pending(p_limit integer default 20)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'comment', x.malfunction_comment, 'title', x.title) order by x.malfunction_reported_at), '[]'::jsonb)
    from (
      select i.id, i.malfunction_comment, i.title, i.malfunction_reported_at
        from app.items i
       where i.malfunction_reported_at is not null
         and app.item_malfunction_cause(i) = 'pending'
       order by i.malfunction_reported_at
       limit least(greatest(coalesce(p_limit, 20), 1), 50)
    ) x
$$;
revoke all on function app.malfunction_cause_pending(integer) from public, anon, authenticated;
grant execute on function app.malfunction_cause_pending(integer) to service_role;

create or replace function app.save_malfunction_causes(p_judgments jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  saved integer := 0;
  j jsonb;
  item app.items;
begin
  if jsonb_typeof(p_judgments) <> 'array' then raise exception '判断の形式が不正です'; end if;
  for j in select value from jsonb_array_elements(p_judgments) loop
    if coalesce(j->>'cause', '') not in ('body', 'remote', 'both', 'unclear') then continue; end if;
    select * into item from app.items where id = (j->>'id')::uuid;
    if not found or item.malfunction_reported_at is null then continue; end if;
    -- 判断した時の文章と今の文章が同じときだけ保存する（途中で書き換わったら次の回にやり直す）。
    if md5(coalesce(item.malfunction_comment, '')) is distinct from j->>'comment_md5' then continue; end if;
    insert into app.malfunction_cause_judgments(item_id, reported_at, comment_md5, cause, reason, source)
    values (item.id, item.malfunction_reported_at, j->>'comment_md5', j->>'cause', left(coalesce(j->>'reason', ''), 300), 'gemini')
    on conflict (item_id) do update set reported_at = excluded.reported_at, comment_md5 = excluded.comment_md5,
      cause = excluded.cause, reason = excluded.reason, source = excluded.source, judged_at = now();
    saved := saved + 1;
  end loop;
  return saved;
end $$;
revoke all on function app.save_malfunction_causes(jsonb) from public, anon, authenticated;
grant execute on function app.save_malfunction_causes(jsonb) to service_role;

-- 受取評価の送信条件（marketplace_receipt_context）に入れる。
-- ・本体：動作不良の報告があり、原因が「リモコン」と決まっていなければ送らない（本体・両方・不明・判断待ち）。
-- ・付属品（リモコン）：本体の原因を◯×・Geminiの判断で決める。決まらなければ今までの文章の見分けを使う。
do $rewrite$
declare
  src text;
  old_scope constant text := 'then app.receipt_fault_report_scope(p.malfunction_comment)';
  new_scope constant text := 'then case when app.item_malfunction_cause(p) in (''body'',''remote'',''both'') then app.item_malfunction_cause(p) else app.receipt_fault_report_scope(p.malfunction_comment) end';
  old_first constant text := '      when report.scope in (''remote'',''both'') then null';
  new_first constant text := '      when not i.is_accessory and i.malfunction_reported_at is not null and app.item_malfunction_cause(i) is distinct from ''remote'' then null' || E'\n' || '      when report.scope in (''remote'',''both'') then null';
begin
  src := pg_get_functiondef('app.marketplace_receipt_context(app.marketplace,text)'::regprocedure);
  if strpos(src, old_scope) = 0 or strpos(src, old_first) = 0 then
    raise exception '受取評価の条件の置き換え先が見つかりません';
  end if;
  src := replace(src, old_scope, new_scope);
  src := replace(src, old_first, new_first);
  execute src;
end
$rewrite$;

notify pgrst, 'reload schema';

-- 10分ごとに、◯×で決まらない動作不良の原因を Gemini で判断する。
select cron.schedule('malfunction-cause-ai', '*/10 * * * *', $cmd$
  with config as (
    select (select decrypted_secret from vault.decrypted_secrets where name='delivery_push_project_url') project_url,
           (select decrypted_secret from vault.decrypted_secrets where name='amazon_daily_sync_token') token
  )
  select net.http_post(
    url := rtrim(project_url,'/') || '/functions/v1/malfunction-cause-ai',
    headers := jsonb_build_object('Content-Type','application/json','x-amazon-cron-token',token),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  ) from config where project_url is not null and token is not null;
$cmd$);
