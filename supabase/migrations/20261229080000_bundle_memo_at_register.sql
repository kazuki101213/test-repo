-- 2026-12-29 ユーザー指示「さっき3件登録したやつ、同梱なのに、なんでコメント欄に同梱って書いてないの」
-- 「まとめて取引の商品は、追跡番号を待たず、登録した時に同梱と入るように」→「うん」：
-- 今までの同梱の文言は、発送されて同じ追跡番号が入ってから、1時間ごとの処理（auto-bundle-memo）で書いていた。
-- ヤフオクで一緒に買ったまとめて取引の組を控えておき、在庫に登録した時点で仕入担当者からのコメントに書く。
-- ・組は、拡張機能「商品リスト登録」が支払い画面を開いた時に、まとめて取引の商品一覧から読んで送る。
-- ・組のうち登録済みの番号が2つ以上になったら「2731、2732同梱。」と書き、
--   残りがあとから登録されたら、その文言を「2731、2732、2733同梱。」に書き直す（文言が2つ並ばない）。
-- ・組の控えが登録より後に届いた時も、届いた時点で書く。
-- ・ほかのコメントは消さず「 / 」で後ろに足す。予備のリモコンを使った商品（「利用記録」がある）は今までどおり除く。
-- ・追跡番号の処理も残す（スマホで払ったなど、控えが無い組のため）。同じ番号を全部含む文言がもうあれば、そちらは足さない。
-- 売る側のまとめて取引（delivery_line_bundles）とは別のもの。

create table if not exists app.purchase_bundle_members (
  marketplace text not null check (marketplace = 'ヤフオク'),
  marketplace_item_id text not null,
  bundle_key text not null,            -- 代表の商品ID
  observed_at timestamptz not null default now(),
  recorded_by uuid,
  primary key (marketplace, marketplace_item_id)
);
create index if not exists purchase_bundle_members_key on app.purchase_bundle_members(marketplace, bundle_key);
alter table app.purchase_bundle_members enable row level security;
revoke all on app.purchase_bundle_members from public, anon, authenticated;

-- 渡した商品のコメントに、同梱の文言（「2731、2732同梱。」）を書く。同じ番号を全部含む文言がもうあれば何もしない。
-- p_extend：番号が一部だけの文言（「2731、2732同梱」）があれば、後ろに足さずにその文言を新しい番号に書き直す。
create or replace function app.write_bundle_memo(p_item_ids uuid[], p_lots integer[], p_extend boolean)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_phrase text := array_to_string(p_lots, '、') || '同梱';
  v_total integer := 0;
  v_part text;
  v_covered boolean;
  v_smaller text;
  r record;
begin
  if coalesce(array_length(p_lots, 1), 0) < 2 then return 0; end if;
  for r in select i.id, coalesce(i.memo, '') as memo from app.items i
            where i.id = any(p_item_ids) and coalesce(i.memo, '') !~ '利用記録'
            order by i.id for update loop
    v_covered := false; v_smaller := null;
    for v_part in select m[1] from regexp_matches(r.memo, '([0-9]{1,9}(?:[、，,][0-9]{1,9})+)同梱', 'g') m loop
      if regexp_split_to_array(v_part, '[、，,]')::integer[] @> p_lots then v_covered := true;
      elsif p_extend and regexp_split_to_array(v_part, '[、，,]')::integer[] <@ p_lots then v_smaller := coalesce(v_smaller, v_part || '同梱');
      end if;
    end loop;
    if v_covered then continue; end if;
    update app.items i
       set memo = case when v_smaller is not null then replace(r.memo, v_smaller, v_phrase)
                       when btrim(r.memo) = '' then v_phrase || '。'
                       else r.memo || ' / ' || v_phrase || '。' end
     where i.id = r.id;
    v_total := v_total + 1;
  end loop;
  return v_total;
end
$$;
revoke all on function app.write_bundle_memo(uuid[], integer[], boolean) from public, anon, authenticated;

-- 控えてある1組について、在庫に登録済みの商品のコメントを今の番号にそろえる。
create or replace function app.apply_purchase_bundle_memo(p_marketplace text, p_bundle_key text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_lots integer[];
  v_ids uuid[];
begin
  -- 同じ組を同時に登録しても、後の方が先の登録を見てから書く
  perform pg_advisory_xact_lock(hashtextextended('purchase-bundle:' || p_marketplace || ':' || p_bundle_key, 0));
  select array_agg(distinct i.lot_seq order by i.lot_seq), array_agg(i.id) into v_lots, v_ids
    from app.purchase_bundle_members b
    join app.items i on i.marketplace::text = b.marketplace and i.marketplace_item_id = b.marketplace_item_id
   where b.marketplace = p_marketplace and b.bundle_key = p_bundle_key
     and i.lot_seq is not null and coalesce(i.memo, '') !~ '利用記録';
  return app.write_bundle_memo(v_ids, v_lots, true);
end
$$;
revoke all on function app.apply_purchase_bundle_memo(text, text) from public, anon, authenticated;

-- 拡張機能から：まとめて取引の組（代表と、代表を含む全部の商品ID）を控える。
create or replace function app.record_purchase_bundle(p_marketplace text, p_bundle_key text, p_item_ids text[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text := btrim(coalesce(p_bundle_key, ''));
  v_ids text[];
begin
  if coalesce(app.current_role()::text, '') not in ('admin', 'purchaser') then
    raise exception '仕入れを登録できる担当者でログインしてください。' using errcode = '42501';
  end if;
  select array_agg(distinct btrim(v)) into v_ids from unnest(p_item_ids) v;
  if p_marketplace is distinct from 'ヤフオク' or coalesce(cardinality(v_ids), 0) not between 2 and 30
     or not (v_key = any(v_ids))
     or exists (select 1 from unnest(v_ids) v where v is null or v !~ '^([a-z][0-9]{6,12}|[0-9]{10})$') then
    raise exception 'まとめて取引の組を確認してください。' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('purchase-bundle:' || p_marketplace || ':' || v_key, 0));
  delete from app.purchase_bundle_members b
   where b.marketplace = p_marketplace and b.bundle_key = v_key and not (b.marketplace_item_id = any(v_ids));
  insert into app.purchase_bundle_members (marketplace, marketplace_item_id, bundle_key, recorded_by)
  select p_marketplace, v, v_key, auth.uid() from unnest(v_ids) v order by v
  on conflict (marketplace, marketplace_item_id) do update
    set bundle_key = excluded.bundle_key, observed_at = now(), recorded_by = excluded.recorded_by;
  return app.apply_purchase_bundle_memo(p_marketplace, v_key);
end
$$;
revoke all on function app.record_purchase_bundle(text, text, text[]) from public, anon;
grant execute on function app.record_purchase_bundle(text, text, text[]) to authenticated;

-- 在庫に登録した時。コメントを書けなくても登録は止めない（追跡番号の処理があとで書く）。
create or replace function app.add_purchase_bundle_memo_on_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text;
begin
  select b.bundle_key into v_key from app.purchase_bundle_members b
   where b.marketplace = new.marketplace::text and b.marketplace_item_id = new.marketplace_item_id;
  if v_key is null then return null; end if;
  begin
    perform app.apply_purchase_bundle_memo(new.marketplace::text, v_key);
  exception when others then
    raise warning '同梱のコメントを書けませんでした: %', sqlerrm;
  end;
  return null;
end
$$;
revoke all on function app.add_purchase_bundle_memo_on_insert() from public, anon, authenticated;
drop trigger if exists items_zz_purchase_bundle_memo on app.items;
create trigger items_zz_purchase_bundle_memo after insert on app.items
  for each row when (new.marketplace = 'ヤフオク' and new.marketplace_item_id is not null)
  execute function app.add_purchase_bundle_memo_on_insert();

-- 1時間ごとの追跡番号の処理：同じ番号を全部含む文言がもうあれば足さない。ほかは今までどおり（消さずに後ろに足す）。
-- 3点のうち2点に先に追跡番号が入っても、「2731、2732、2733同梱。」の後ろに「2731、2732同梱。」を足さない。
create or replace function app.add_bundle_memos()
returns integer
language plpgsql
security definer
set search_path = app, public
as $$
declare
  g record;
  v_total integer := 0;
begin
  for g in
    select c.tracking_norm, c.lot_seqs, c.item_ids
    from app.bundle_memo_candidate_groups() c
    left join app.bundle_memo_groups b on b.tracking_norm = c.tracking_norm
    where b.item_ids is distinct from c.item_ids
  loop
    v_total := v_total + app.write_bundle_memo(g.item_ids, g.lot_seqs, false);
    insert into app.bundle_memo_groups(tracking_norm, lot_seqs, item_ids, checked_at)
    values (g.tracking_norm, g.lot_seqs, g.item_ids, now())
    on conflict (tracking_norm) do update set lot_seqs = excluded.lot_seqs, item_ids = excluded.item_ids, checked_at = excluded.checked_at;
  end loop;
  return v_total;
end
$$;
revoke all on function app.add_bundle_memos() from public, anon, authenticated;
