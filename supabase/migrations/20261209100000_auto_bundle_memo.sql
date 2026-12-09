-- 2026-12-09 ユーザー指示「もし追跡番号が同じだった場合で、仕入れ担当者からのコメントで文言入ってなければ追加してほしい。
-- 今入ってる商品はいいんだけど、今後定期でそういうルールを作ってほしい」
-- ルール：1つの箱に2つ以上の商品が同梱なら、仕入担当者からのコメント（items.memo）に「2576、2579同梱。」と書く。
-- 1時間ごとに、追跡番号が同じで番号（lot_seq）が2つ以上ある組を探し、文言が無い商品にだけ足す。
-- ・今ある組（この migration を当てた時点）は対象外（ユーザー指示「今入ってる商品はいい」）。基準として控えておき、
--   その後に新しくできた組・商品が増えた組だけを扱う。
-- ・予備のリモコンを使った商品（コメントに「利用記録」がある）は、元の箱の追跡番号を引き継いでいるだけなので除く。
-- ・既にコメントがあれば消さずに「 / 」でつないで後ろに足す。削除や書き換えはしない。

create table if not exists app.bundle_memo_groups (
  tracking_norm text primary key,
  lot_seqs integer[] not null,
  item_ids uuid[] not null,
  checked_at timestamptz not null default now()
);
alter table app.bundle_memo_groups enable row level security;
revoke all on app.bundle_memo_groups from public, anon, authenticated;

create or replace function app.bundle_memo_candidate_groups()
returns table(tracking_norm text, lot_seqs integer[], item_ids uuid[])
language sql stable
set search_path = app, public
as $$
  with elig as (
    select i.id, i.lot_seq, regexp_replace(coalesce(i.tracking_no, ''), '\D', '', 'g') as tn
    from app.items i
    where coalesce(i.memo, '') !~ '利用記録'
  )
  select e.tn, array_agg(distinct e.lot_seq order by e.lot_seq), array_agg(e.id order by e.id)
  from elig e
  where length(e.tn) >= 10
  group by e.tn
  having count(distinct e.lot_seq) >= 2
$$;
revoke all on function app.bundle_memo_candidate_groups() from public, anon, authenticated;

create or replace function app.add_bundle_memos()
returns integer
language plpgsql
security definer
set search_path = app, public
as $$
declare
  g record;
  v_phrase text;
  v_n integer;
  v_total integer := 0;
begin
  for g in
    select c.tracking_norm, c.lot_seqs, c.item_ids
    from app.bundle_memo_candidate_groups() c
    left join app.bundle_memo_groups b on b.tracking_norm = c.tracking_norm
    -- 番号が同じでも商品（行）が増えたら扱う（Codex 指摘）
    where b.item_ids is distinct from c.item_ids
  loop
    v_phrase := array_to_string(g.lot_seqs, '、') || '同梱';
    -- 組に商品が増えたときも、前の文言は消さず書き換えず、新しい文言を後ろに足すだけ（Codex 指摘・ユーザー指示「追加」）。
    update app.items i
       set memo = case when nullif(btrim(coalesce(i.memo, '')), '') is null then v_phrase || '。'
                       else i.memo || ' / ' || v_phrase || '。' end
     where regexp_replace(coalesce(i.tracking_no, ''), '\D', '', 'g') = g.tracking_norm
       and coalesce(i.memo, '') !~ '利用記録'
       and position(v_phrase in coalesce(i.memo, '')) = 0;
    get diagnostics v_n = row_count;
    v_total := v_total + v_n;
    insert into app.bundle_memo_groups(tracking_norm, lot_seqs, item_ids, checked_at)
    values (g.tracking_norm, g.lot_seqs, g.item_ids, now())
    on conflict (tracking_norm) do update set lot_seqs = excluded.lot_seqs, item_ids = excluded.item_ids, checked_at = excluded.checked_at;
  end loop;
  return v_total;
end
$$;
revoke all on function app.add_bundle_memos() from public, anon, authenticated;

-- 今ある組は基準として控える（文言は足さない）
insert into app.bundle_memo_groups(tracking_norm, lot_seqs, item_ids)
select tracking_norm, lot_seqs, item_ids from app.bundle_memo_candidate_groups()
on conflict (tracking_norm) do nothing;

-- 1時間ごと（毎時15分）
do $$ begin perform cron.unschedule(jobid) from cron.job where jobname = 'auto-bundle-memo'; end $$;
select cron.schedule('auto-bundle-memo', '15 * * * *', $cmd$ select app.add_bundle_memos(); $cmd$);
