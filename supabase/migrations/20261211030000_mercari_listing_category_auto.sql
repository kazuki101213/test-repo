-- 2026-12-11 ユーザー指示「なんでこっちが手作業で入力しないといけないの？ちゃんと判断して、自動で入力するようにしてよ」。
-- メルカリに出品するときの「出品カテゴリ」を、商品ごとに自動で決める。
-- 決め方（上から順に、当てはまったものを使う）：
--   1. 同じ商品を前にメルカリへ出品して成功したときのカテゴリ（番号で覚えたもの。名前だけの昔の出品は、その名前のカテゴリが1つだけのとき）
--   2. フリマウォッチがメルカリを型番で検索した結果のうち、出品名に型番があり付属品でない出品のカテゴリの多数決
--      （2件以上、かつ全体の半分を超えるもの）
-- どちらも無ければ今までどおり手で入力する。
-- カテゴリは同じ名前がいくつもある（例：「充電器」は6つ）ので、番号と、上の段からの道筋を一緒に返す。
-- 拡張機能は名前で検索せず、道筋の番号をたどって選ぶ。

create table if not exists app.product_mercari_category_votes (
  product_id uuid not null references app.products(id) on delete cascade,
  category_id integer not null,
  votes integer not null check (votes > 0 and votes <= 100000),
  updated_at timestamptz not null default now(),
  primary key (product_id, category_id)
);
alter table app.product_mercari_category_votes enable row level security;
revoke all on app.product_mercari_category_votes from public, anon, authenticated;

-- メルカリのカテゴリの道筋（上の段から順に {id,name}）。無いカテゴリなら null。
create or replace function app.mercari_category_trail(p_category_id integer)
returns jsonb language sql stable set search_path to '' as $$
  with recursive up as (
    select c.id, c.name, c.parent_id, 0 as depth from app.mercari_categories c where c.id = p_category_id
    union all
    select c.id, c.name, c.parent_id, up.depth + 1 from app.mercari_categories c join up on c.id = up.parent_id
    where up.depth < 10
  )
  select case when exists (select 1 from up) then
    (select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by depth desc) from up) end
$$;
revoke all on function app.mercari_category_trail(integer) from public, anon, authenticated;

-- 商品のメルカリの出品カテゴリ（決まらなければ null）。下の段が無いカテゴリ（選べる一番下）だけ返す。
create or replace function app.product_mercari_listing_category(p_product_id uuid)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare
  chosen integer;
  source text;
  total integer;
  top_votes integer;
begin
  if p_product_id is null then return null; end if;
  -- 1. 前にメルカリへ出品して成功したカテゴリ（新しい順）
  select coalesce(
           case when (o.payload->>'mercariCategoryId') ~ '^[0-9]{1,9}$' then (o.payload->>'mercariCategoryId')::integer end,
           (select min(c.id) from app.mercari_categories c
             where c.name = btrim(o.payload->>'listingCategory')
               and not exists (select 1 from app.mercari_categories d where d.parent_id = c.id)
             having count(*) = 1))
    into chosen
    from app.seller_operations o join app.items i on i.id = o.item_id
   where i.product_id = p_product_id and not coalesce(i.is_accessory, false)
     and o.kind = 'listing' and o.channel = 'メルカリ' and o.status = 'succeeded'
     and (o.payload ? 'mercariCategoryId' or o.payload ? 'listingCategory')
     and coalesce(
           case when (o.payload->>'mercariCategoryId') ~ '^[0-9]{1,9}$' then (o.payload->>'mercariCategoryId')::integer end,
           (select min(c.id) from app.mercari_categories c
             where c.name = btrim(o.payload->>'listingCategory')
               and not exists (select 1 from app.mercari_categories d where d.parent_id = c.id)
             having count(*) = 1)) is not null
   order by o.created_at desc limit 1;
  source := 'listing';
  -- 2. フリマウォッチの検索結果の多数決
  if chosen is null then
    select sum(v.votes) into total from app.product_mercari_category_votes v
      join app.mercari_categories c on c.id = v.category_id
     where v.product_id = p_product_id
       and not exists (select 1 from app.mercari_categories d where d.parent_id = c.id);
    select v.category_id, v.votes into chosen, top_votes from app.product_mercari_category_votes v
      join app.mercari_categories c on c.id = v.category_id
     where v.product_id = p_product_id
       and not exists (select 1 from app.mercari_categories d where d.parent_id = c.id)
     order by v.votes desc, v.category_id limit 1;
    if chosen is null or top_votes < 2 or top_votes * 2 <= total then return null; end if;
    source := 'market';
  end if;
  if exists (select 1 from app.mercari_categories d where d.parent_id = chosen) then return null; end if;
  return (select jsonb_build_object('id', chosen, 'name', t->-1->>'name', 'trail', t, 'source', source,
                                    'path', (select string_agg(e->>'name', ' > ' order by n) from jsonb_array_elements(t) with ordinality as x(e, n)))
            from (select app.mercari_category_trail(chosen) as t) s where t is not null);
end $$;
revoke all on function app.product_mercari_listing_category(uuid) from public, anon, authenticated;

-- 出品画面用：その商品を見られる人（管理者・仕入れ担当・その商品の納品担当。items の RLS と同じ条件）にだけ返す。
create or replace function app.listing_mercari_category(p_item_id uuid)
returns jsonb language sql stable security definer set search_path to '' as $$
  select app.product_mercari_listing_category(i.product_id)
    from app.items i
   where i.id = p_item_id and i.sales_channel = 'メルカリ' and not coalesce(i.is_accessory, false)
     and auth.uid() is not null
     and (app.current_role() in ('admin', 'purchaser') or i.deliverer_id = app.current_staff_id())
$$;
revoke all on function app.listing_mercari_category(uuid) from public, anon;
grant execute on function app.listing_mercari_category(uuid) to authenticated;

-- フリマウォッチから：商品ごとのカテゴリの数（それまでの合計）を入れる。管理者だけ。
create or replace function app.watch_report_mercari_categories(p_rows jsonb)
returns integer language plpgsql security definer set search_path to '' as $$
declare n integer;
begin
  if auth.uid() is null or not app.is_admin() then raise exception '管理者認証が必要です' using errcode = '42501'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 5000 then raise exception 'カテゴリの報告が不正です' using errcode = '22023'; end if;
  with rows as (
    select (r->>'product_id')::uuid as product_id, (r->>'category_id')::integer as category_id, least((r->>'votes')::integer, 100000) as votes
      from jsonb_array_elements(p_rows) r
     where (r->>'product_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' and (r->>'category_id') ~ '^[0-9]{1,9}$' and (r->>'votes') ~ '^[0-9]{1,9}$'
  ), ok as (
    select distinct on (r.product_id, r.category_id) r.* from rows r
      join app.products p on p.id = r.product_id
      join app.mercari_categories c on c.id = r.category_id
     where r.votes > 0
     order by r.product_id, r.category_id, r.votes desc
  ), up as (
    insert into app.product_mercari_category_votes as v (product_id, category_id, votes, updated_at)
    select product_id, category_id, votes, now() from ok
    on conflict (product_id, category_id) do update set votes = greatest(v.votes, excluded.votes), updated_at = now()
      where excluded.votes > v.votes
    returning 1
  ) select count(*) into n from up;
  return n;
end $$;
revoke all on function app.watch_report_mercari_categories(jsonb) from public, anon;
grant execute on function app.watch_report_mercari_categories(jsonb) to authenticated;

-- フリマウォッチへ：カテゴリがまだ決まっていない、メルカリへ出品待ちの商品（型番つき）。管理者だけ。
-- フリマウォッチはこれを少しずつ（10分に1回・数件）型番で検索し、カテゴリの数を報告する。
-- 渡した商品は時刻を残し、24時間は渡さない（決まらない商品が先頭に居座って、ほかの商品が調べられなくならないように）。
create table if not exists app.product_mercari_category_lookups (
  product_id uuid primary key references app.products(id) on delete cascade,
  looked_at timestamptz not null default now()
);
alter table app.product_mercari_category_lookups enable row level security;
revoke all on app.product_mercari_category_lookups from public, anon, authenticated;

create or replace function app.watch_mercari_category_lookups(p_limit integer default 5)
returns table (product_id uuid, model_no text)
language plpgsql volatile security definer set search_path to '' as $$
#variable_conflict use_column
begin
  if auth.uid() is null or not app.is_admin() then raise exception '管理者認証が必要です' using errcode = '42501'; end if;
  return query
    with picked as (
      select p.id, btrim(p.model_no) as model_no, l.looked_at
        from app.products p
        left join app.product_mercari_category_lookups l on l.product_id = p.id
       where nullif(btrim(p.model_no), '') is not null
         and (l.looked_at is null or l.looked_at < now() - interval '24 hours')
         and exists (select 1 from app.items i where i.product_id = p.id and i.sales_channel = 'メルカリ'
                      and i.status = '商品登録前' and not coalesce(i.is_accessory, false))
         and app.product_mercari_listing_category(p.id) is null
       order by l.looked_at nulls first, p.id
       limit greatest(1, least(coalesce(p_limit, 5), 20))
    ), marked as (
      insert into app.product_mercari_category_lookups as x (product_id, looked_at)
      select id, now() from picked
      on conflict (product_id) do update set looked_at = excluded.looked_at
      returning x.product_id
    )
    select picked.id, picked.model_no from picked join marked on marked.product_id = picked.id;
end $$;
revoke all on function app.watch_mercari_category_lookups(integer) from public, anon;
grant execute on function app.watch_mercari_category_lookups(integer) to authenticated;
