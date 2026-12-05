-- 2026-12-06 ユーザー指示：メルカリのカテゴリを全部洗い出し、商品ごとのAmazonのカテゴリと紐付けて、メルカリの検索をカテゴリで絞る。
-- メルカリのカテゴリもAmazonのカテゴリも変わることがあるので、月に1回取り直す。
-- ・Amazonのカテゴリ：Edge関数 amazon-category-refresh が商品ごとにAmazonのカタログ（SP-API）から取り直す（30日たった商品だけ、10分ごとに少しずつ）。
-- ・メルカリのカテゴリ：フリマウォッチ（監視PC）が月に1回メルカリから全部取り直し、replace_mercari_categories で入れ替える。
-- ・対応表 amazon_mercari_category_map：Amazonのカテゴリ → メルカリのカテゴリ（いくつでも）。商品のメルカリのカテゴリは
--   mercari_category_ids(商品) で出す（メルカリ側に今あるカテゴリだけ）。対応が無い・空なら絞らない（今までどおりの検索）。

alter table app.products add column if not exists amazon_category_id text;
alter table app.products add column if not exists amazon_category_name text;
alter table app.products add column if not exists amazon_category_path text;
alter table app.products add column if not exists amazon_category_checked_at timestamptz;

create table if not exists app.mercari_categories (
  id integer primary key,
  name text not null,
  parent_id integer,
  path text not null,
  refreshed_at timestamptz not null default now()
);
alter table app.mercari_categories enable row level security;
revoke all on app.mercari_categories from public, anon, authenticated;
grant select on app.mercari_categories to authenticated;
drop policy if exists mercari_categories_read on app.mercari_categories;
create policy mercari_categories_read on app.mercari_categories for select to authenticated using (true);

create table if not exists app.amazon_mercari_category_map (
  amazon_category_id text primary key,
  amazon_category_path text,
  mercari_category_ids integer[] not null default '{}',
  note text,
  updated_at timestamptz not null default now()
);
alter table app.amazon_mercari_category_map enable row level security;
revoke all on app.amazon_mercari_category_map from public, anon, authenticated;
grant select on app.amazon_mercari_category_map to authenticated;
drop policy if exists amazon_mercari_category_map_read on app.amazon_mercari_category_map;
create policy amazon_mercari_category_map_read on app.amazon_mercari_category_map for select to authenticated using (true);

-- 商品のメルカリのカテゴリ（PostgREST の計算列：products?select=...,mercari_category_ids）。メルカリに今あるカテゴリだけ。
create or replace function app.mercari_category_ids(p app.products)
returns integer[] language sql stable set search_path = '' as $$
  select coalesce((select array_agg(c.id order by c.id)
                     from app.amazon_mercari_category_map m
                     cross join lateral unnest(m.mercari_category_ids) x(id)
                     join app.mercari_categories c on c.id = x.id
                    where m.amazon_category_id = p.amazon_category_id), '{}')
$$;
grant execute on function app.mercari_category_ids(app.products) to authenticated;

-- メルカリのカテゴリを全部入れ替える（監視PCのフリマウォッチが月に1回。管理者のログインで呼ぶ）。
-- p_rows: [{"id":3888,"name":"テレビ・オーディオ・カメラ","parent_id":0}, ...]。名前の道筋はここで作る。
create or replace function app.replace_mercari_categories(p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare before_count integer; added integer; removed integer; total integer; missing integer[];
begin
  if auth.uid() is null or not app.is_admin() then raise exception '管理者だけが使えます' using errcode = '42501'; end if;
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'メルカリのカテゴリの形が違います' using errcode = '22023'; end if;
  select count(*) into before_count from app.mercari_categories;
  drop table if exists pg_temp.mercari_incoming;
  create temporary table mercari_incoming(id integer primary key, name text not null, parent_id integer, path text) on commit drop;
  insert into mercari_incoming(id, name, parent_id)
  select (r->>'id')::integer, btrim(r->>'name'), nullif((r->>'parent_id')::integer, 0)
    from jsonb_array_elements(p_rows) r
   where jsonb_typeof(r) = 'object' and (r->>'id') ~ '^[0-9]{1,9}$' and coalesce(r->>'parent_id', '0') ~ '^[0-9]{1,9}$'
     and length(btrim(coalesce(r->>'name',''))) between 1 and 200
  on conflict (id) do nothing;
  -- 全消し防止：正しく読めた行が1000件以上・今ある件数の8割以上・元の行の95%以上でなければ、何も変えずに中止
  select count(*) into total from mercari_incoming;
  if total < 1000 or total < before_count * 0.8 or total < jsonb_array_length(p_rows) * 0.95 then
    raise exception 'メルカリのカテゴリの取り込みを中止しました（読めた % 件・元 % 行・今 % 件）', total, jsonb_array_length(p_rows), before_count using errcode = '22023';
  end if;
  -- 親が一覧に無い行は一番上の扱い。親子が輪になっている・深すぎる（20段超）なら中止。
  update mercari_incoming i set parent_id = null where parent_id is not null and not exists (select 1 from mercari_incoming p where p.id = i.parent_id);
  with recursive up(id, cur, names, depth) as (
    select i.id, i.parent_id, array[i.name], 0 from mercari_incoming i
    union all
    select up.id, p.parent_id, p.name || up.names, up.depth + 1 from up join mercari_incoming p on p.id = up.cur where up.depth < 21
  )
  update mercari_incoming i set path = array_to_string(u.names, ' > ')
    from (select distinct on (id) id, names, cur, depth from up order by id, depth desc) u
   where u.id = i.id;
  if exists (select 1 from mercari_incoming where path is null)
     or exists (with recursive up(id, cur, depth) as (
                  select i.id, i.parent_id, 0 from mercari_incoming i
                  union all select up.id, p.parent_id, up.depth + 1 from up join mercari_incoming p on p.id = up.cur where up.depth < 21)
                select 1 from up where up.depth >= 21 and up.cur is not null) then
    raise exception 'メルカリのカテゴリの親子が輪になっているか深すぎます（取り込みを中止）' using errcode = '22023';
  end if;
  select count(*) into added from mercari_incoming i where not exists (select 1 from app.mercari_categories c where c.id = i.id);
  select count(*) into removed from app.mercari_categories c where not exists (select 1 from mercari_incoming i where i.id = c.id);
  delete from app.mercari_categories c where not exists (select 1 from mercari_incoming i where i.id = c.id);
  insert into app.mercari_categories(id, name, parent_id, path, refreshed_at)
  select i.id, i.name, i.parent_id, i.path, now() from mercari_incoming i
  on conflict (id) do update set name = excluded.name, parent_id = excluded.parent_id, path = excluded.path, refreshed_at = now();
  select count(*) into total from app.mercari_categories;
  -- 対応表が指しているのに、メルカリから無くなったカテゴリ
  select array_agg(distinct x.id order by x.id) into missing
    from app.amazon_mercari_category_map m cross join lateral unnest(m.mercari_category_ids) x(id)
   where not exists (select 1 from app.mercari_categories c where c.id = x.id);
  if missing is not null then
    perform app.record_sale_notice(jsonb_build_array('mercari-category-missing', missing::text)::text, null,
      left('メルカリのカテゴリが変わり、対応表のカテゴリ ' || array_to_string(missing, '・') || ' が無くなりました。その商品はカテゴリで絞らずに検索しています。対応表の見直しが必要です', 250));
  end if;
  return jsonb_build_object('before', before_count, 'total', total, 'added', added, 'removed', removed, 'missing_in_map', coalesce(missing, '{}'));
end $$;
revoke all on function app.replace_mercari_categories(jsonb) from public, anon;
grant execute on function app.replace_mercari_categories(jsonb) to authenticated;

-- Amazonのカテゴリを取り直す商品（Edge関数 amazon-category-refresh 用）：30日以上取り直していない、使っている商品。
create or replace function app.amazon_category_refresh_targets(p_limit integer)
returns table(id uuid, asin text) language sql stable security definer set search_path = '' as $$
  select p.id, btrim(p.asin) from app.products p
   where p.is_active and coalesce(btrim(p.asin), '') ~ '^[A-Z0-9]{10}$'
     and (p.amazon_category_checked_at is null or p.amazon_category_checked_at < now() - interval '30 days')
   order by p.amazon_category_checked_at nulls first, p.product_no
   limit greatest(1, least(p_limit, 100))
$$;
revoke all on function app.amazon_category_refresh_targets(integer) from public, anon, authenticated;
grant execute on function app.amazon_category_refresh_targets(integer) to service_role;

create or replace function app.save_amazon_category(p_product uuid, p_category_id text, p_category_name text, p_category_path text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update app.products set
    amazon_category_id = coalesce(nullif(btrim(p_category_id), ''), amazon_category_id),
    amazon_category_name = coalesce(nullif(btrim(p_category_name), ''), amazon_category_name),
    amazon_category_path = coalesce(nullif(btrim(p_category_path), ''), amazon_category_path),
    amazon_category_checked_at = now()
  where id = p_product;
  return found;
end $$;
revoke all on function app.save_amazon_category(uuid, text, text, text) from public, anon, authenticated;
grant execute on function app.save_amazon_category(uuid, text, text, text) to service_role;

-- 1日1回の点検：取り直しが止まっていないか、対応表にないAmazonのカテゴリが無いか。1回ずつ知らせる。
create or replace function app.check_category_health()
returns integer language plpgsql security definer set search_path = '' as $$
declare sent integer := 0; last_mercari timestamptz; stale integer; r record;
begin
  select max(refreshed_at) into last_mercari from app.mercari_categories;
  if last_mercari is not null and last_mercari < now() - interval '35 days' then
    if app.record_sale_notice(jsonb_build_array('category-health', 'mercari', last_mercari)::text, null,
      'メルカリのカテゴリの取り直し（月1回）が止まっています（最後 ' || to_char(last_mercari at time zone 'Asia/Tokyo', 'MM/DD') || '）') then sent := sent + 1; end if;
  end if;
  select count(*) into stale from app.products p
   where p.is_active and coalesce(btrim(p.asin), '') ~ '^[A-Z0-9]{10}$'
     and (p.amazon_category_checked_at is null or p.amazon_category_checked_at < now() - interval '35 days');
  if stale > 0 then
    if app.record_sale_notice(jsonb_build_array('category-health', 'amazon', to_char(now(), 'YYYY-IW'))::text, null,
      'Amazonのカテゴリの取り直し（月1回）が済んでいない商品が ' || stale || ' 件あります') then sent := sent + 1; end if;
  end if;
  for r in
    select p.amazon_category_id, min(p.amazon_category_path) path, count(*) n from app.products p
     where p.is_active and p.amazon_category_id is not null
       and not exists (select 1 from app.amazon_mercari_category_map m where m.amazon_category_id = p.amazon_category_id)
     group by p.amazon_category_id
  loop
    if app.record_sale_notice(jsonb_build_array('category-health', 'unmapped', r.amazon_category_id)::text, null,
      left('メルカリのカテゴリと紐付いていないAmazonのカテゴリがあります：' || coalesce(r.path, r.amazon_category_id) || '（' || r.n || '商品。絞らずに検索中）', 250)) then sent := sent + 1; end if;
  end loop;
  return sent;
end $$;
revoke all on function app.check_category_health() from public, anon, authenticated;

do $$ begin perform cron.unschedule(jobid) from cron.job where jobname = 'category-health'; end $$;
select cron.schedule('category-health', '30 0 * * *', $cmd$ select app.check_category_health(); $cmd$);

do $$ begin perform cron.unschedule(jobid) from cron.job where jobname = 'amazon-category-refresh'; end $$;
select cron.schedule('amazon-category-refresh', '*/10 * * * *', $cmd$
  with config as (
    select (select decrypted_secret from vault.decrypted_secrets where name='delivery_push_project_url') project_url,
           (select decrypted_secret from vault.decrypted_secrets where name='amazon_daily_sync_token') token
  )
  select net.http_post(
    url := rtrim(project_url,'/') || '/functions/v1/amazon-category-refresh',
    headers := jsonb_build_object('Content-Type','application/json','x-amazon-cron-token',token),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  ) from config where project_url is not null and token is not null;
$cmd$);

notify pgrst, 'reload schema';
