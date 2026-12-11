-- 2026-12-11 ユーザー指示「Yahoo!の件も自動で入力できるようにやって」。
-- メルカリと同じように、ヤフオクに出品するときの「出品カテゴリ」も商品ごとに自動で決める。
-- 決め方（上から順に、当てはまったものを使う）：
--   1. 同じ商品を前にヤフオクへ出品して成功したときのカテゴリ（番号で覚えたもの）
--   2. フリマウォッチがヤフオクを型番で検索した結果（出品中と落札済み）のうち、出品名に型番があり付属品でない出品のカテゴリの多数決
--      （2件以上、かつ全体の半分を超えるもの）
-- どちらも無ければ今までどおり（ブルーレイレコーダーは「ブルーレイレコーダー > メーカー」、ほかは手で入力）。
-- ヤフオクのカテゴリの名前と道筋は、検索結果に付いてくるもの（categoryPath）をフリマウォッチが一緒に送って覚える。
-- 拡張機能はカテゴリを名前で検索せず、番号で出品画面を開く（/show/submit?category=番号）。

create table if not exists app.yahoo_categories (
  id bigint primary key check (id > 0),
  name text not null check (char_length(name) between 1 and 100),
  parent_id bigint,
  updated_at timestamptz not null default now()
);
alter table app.yahoo_categories enable row level security;
revoke all on app.yahoo_categories from public, anon, authenticated;

create table if not exists app.product_yahoo_category_votes (
  product_id uuid not null references app.products(id) on delete cascade,
  category_id bigint not null references app.yahoo_categories(id) on delete cascade,
  votes integer not null check (votes > 0 and votes <= 100000),
  updated_at timestamptz not null default now(),
  primary key (product_id, category_id)
);
alter table app.product_yahoo_category_votes enable row level security;
revoke all on app.product_yahoo_category_votes from public, anon, authenticated;

create table if not exists app.product_yahoo_category_lookups (
  product_id uuid primary key references app.products(id) on delete cascade,
  looked_at timestamptz not null default now()
);
alter table app.product_yahoo_category_lookups enable row level security;
revoke all on app.product_yahoo_category_lookups from public, anon, authenticated;

-- ヤフオクのカテゴリの道筋（一番上の段から順に {id,name}。「オークション」のいちばん上は含めない）。無いカテゴリなら null。
create or replace function app.yahoo_category_trail(p_category_id bigint)
returns jsonb language sql stable set search_path to '' as $$
  with recursive up as (
    select c.id, c.name, c.parent_id, 0 as depth from app.yahoo_categories c where c.id = p_category_id
    union all
    select c.id, c.name, c.parent_id, up.depth + 1 from app.yahoo_categories c join up on c.id = up.parent_id
    where up.depth < 12
  )
  select case when exists (select 1 from up) then
    (select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by depth desc) from up) end
$$;
revoke all on function app.yahoo_category_trail(bigint) from public, anon, authenticated;

-- 商品のヤフオクの出品カテゴリ（決まらなければ null）。
create or replace function app.product_yahoo_listing_category(p_product_id uuid)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare
  chosen bigint;
  source text;
  total integer;
  top_votes integer;
begin
  if p_product_id is null then return null; end if;
  -- 1. 前にヤフオクへ出品して成功したカテゴリ（番号で覚えたもの、新しい順）
  select (o.payload->>'yahooCategoryId')::bigint into chosen
    from app.seller_operations o join app.items i on i.id = o.item_id
   where i.product_id = p_product_id and not coalesce(i.is_accessory, false)
     and o.kind = 'listing' and o.channel = 'ヤフオク' and o.status = 'succeeded'
     and (o.payload->>'yahooCategoryId') ~ '^[1-9][0-9]{0,15}$'
     and exists (select 1 from app.yahoo_categories c where c.id = (o.payload->>'yahooCategoryId')::bigint)
   order by o.created_at desc limit 1;
  source := 'listing';
  -- 2. フリマウォッチの検索結果の多数決
  if chosen is null then
    -- 下の段があるカテゴリ（例：メーカーなしの「ブルーレイレコーダー」）は数えない
    select sum(v.votes) into total from app.product_yahoo_category_votes v where v.product_id = p_product_id
       and not exists (select 1 from app.yahoo_categories d where d.parent_id = v.category_id);
    select v.category_id, v.votes into chosen, top_votes from app.product_yahoo_category_votes v
     where v.product_id = p_product_id
       and not exists (select 1 from app.yahoo_categories d where d.parent_id = v.category_id)
     order by v.votes desc, v.category_id limit 1;
    if chosen is null or top_votes < 2 or top_votes * 2 <= total then return null; end if;
    source := 'market';
  end if;
  return (select jsonb_build_object('id', chosen, 'name', t->-1->>'name', 'trail', t, 'source', source,
                                    'path', (select string_agg(e->>'name', ' > ' order by n) from jsonb_array_elements(t) with ordinality as x(e, n)))
            from (select app.yahoo_category_trail(chosen) as t) s where t is not null);
end $$;
revoke all on function app.product_yahoo_listing_category(uuid) from public, anon, authenticated;

-- 出品画面用：その商品を見られる人（管理者・仕入れ担当・その商品の納品担当。items の RLS と同じ条件）にだけ返す。
create or replace function app.listing_yahoo_category(p_item_id uuid)
returns jsonb language sql stable security definer set search_path to '' as $$
  select app.product_yahoo_listing_category(i.product_id)
    from app.items i
   where i.id = p_item_id and i.sales_channel = 'ヤフオク' and not coalesce(i.is_accessory, false)
     and auth.uid() is not null
     and (app.current_role() in ('admin', 'purchaser') or i.deliverer_id = app.current_staff_id())
$$;
revoke all on function app.listing_yahoo_category(uuid) from public, anon;
grant execute on function app.listing_yahoo_category(uuid) to authenticated;

-- フリマウォッチから：商品ごとのカテゴリの数（それまでの合計）と、カテゴリの道筋を入れる。管理者だけ。
-- 行：{product_id, category_id, votes, path:[{id,name},...]}（path は一番上の段から。最後が category_id）
create or replace function app.watch_report_yahoo_categories(p_rows jsonb)
returns integer language plpgsql security definer set search_path to '' as $$
declare n integer;
begin
  if auth.uid() is null or not app.is_admin() then raise exception '管理者認証が必要です' using errcode = '42501'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 5000 then raise exception 'カテゴリの報告が不正です' using errcode = '22023'; end if;
  -- 形の正しい行だけ使う（道筋は1〜10段、番号は正の整数、名前は1〜100字、最後の番号が category_id）
  create temp table pg_temp.yahoo_report_rows on commit drop as
    select (r->>'product_id')::uuid as product_id, (r->>'category_id')::bigint as category_id,
           least((r->>'votes')::integer, 100000) as votes, r->'path' as path
      from jsonb_array_elements(p_rows) r
     where jsonb_typeof(r) = 'object'
       and (r->>'product_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       and (r->>'category_id') ~ '^[1-9][0-9]{0,15}$' and (r->>'votes') ~ '^[1-9][0-9]{0,8}$'
       and jsonb_typeof(r->'path') = 'array' and jsonb_array_length(r->'path') between 1 and 10
       and (r->'path'->-1->>'id') = (r->>'category_id')
       and (select count(distinct e->>'id') from jsonb_array_elements(r->'path') e) = jsonb_array_length(r->'path')
       and not exists (select 1 from jsonb_array_elements(r->'path') e
                        where jsonb_typeof(e) <> 'object' or coalesce(e->>'id', '') !~ '^[1-9][0-9]{0,15}$'
                           or char_length(btrim(coalesce(e->>'name', ''))) not between 1 and 100);
  -- カテゴリの名前と親を覚える（同じ番号は新しい名前で上書き）
  insert into app.yahoo_categories as c (id, name, parent_id, updated_at)
  select distinct on (x.id) x.id, x.name, x.parent_id, now() from (
    select (e->>'id')::bigint as id, btrim(e->>'name') as name,
           case when k > 1 then (r.path->(k::integer - 2)->>'id')::bigint end as parent_id
      from pg_temp.yahoo_report_rows r, jsonb_array_elements(r.path) with ordinality as p(e, k)
  ) x order by x.id
  on conflict (id) do update set name = excluded.name, parent_id = excluded.parent_id, updated_at = now()
    where c.name is distinct from excluded.name or c.parent_id is distinct from excluded.parent_id;
  with ok as (
    select distinct on (r.product_id, r.category_id) r.product_id, r.category_id, r.votes from pg_temp.yahoo_report_rows r
      join app.products p on p.id = r.product_id
     order by r.product_id, r.category_id, r.votes desc
  ), up as (
    insert into app.product_yahoo_category_votes as v (product_id, category_id, votes, updated_at)
    select product_id, category_id, votes, now() from ok
    on conflict (product_id, category_id) do update set votes = greatest(v.votes, excluded.votes), updated_at = now()
      where excluded.votes > v.votes
    returning 1
  ) select count(*) into n from up;
  drop table pg_temp.yahoo_report_rows;
  return n;
end $$;
revoke all on function app.watch_report_yahoo_categories(jsonb) from public, anon;
grant execute on function app.watch_report_yahoo_categories(jsonb) to authenticated;

-- フリマウォッチへ：カテゴリがまだ決まっていない、ヤフオクへ出品待ちの商品（型番つき）。管理者だけ。
-- 渡した商品は時刻を残し、24時間は渡さない。
create or replace function app.watch_yahoo_category_lookups(p_limit integer default 5)
returns table (product_id uuid, model_no text)
language plpgsql volatile security definer set search_path to '' as $$
#variable_conflict use_column
begin
  if auth.uid() is null or not app.is_admin() then raise exception '管理者認証が必要です' using errcode = '42501'; end if;
  return query
    with picked as (
      select p.id, btrim(p.model_no) as model_no, l.looked_at
        from app.products p
        left join app.product_yahoo_category_lookups l on l.product_id = p.id
       where nullif(btrim(p.model_no), '') is not null
         and (l.looked_at is null or l.looked_at < now() - interval '24 hours')
         and exists (select 1 from app.items i where i.product_id = p.id and i.sales_channel = 'ヤフオク'
                      and i.status = '商品登録前' and not coalesce(i.is_accessory, false))
         and app.product_yahoo_listing_category(p.id) is null
       order by l.looked_at nulls first, p.id
       limit greatest(1, least(coalesce(p_limit, 5), 20))
    ), marked as (
      insert into app.product_yahoo_category_lookups as x (product_id, looked_at)
      select id, now() from picked
      on conflict (product_id) do update set looked_at = excluded.looked_at
      returning x.product_id
    )
    select picked.id, picked.model_no from picked join marked on marked.product_id = picked.id;
end $$;
revoke all on function app.watch_yahoo_category_lookups(integer) from public, anon;
grant execute on function app.watch_yahoo_category_lookups(integer) to authenticated;
