-- 2026-12-19 ユーザー指示「仕入れたものについて、仕入れ先の出品者IDとか全て取ってください。裏でメモとして取って。」
-- 仕入れた商品ごとに、商品ページに出ている出品者の情報（ID・名前・評価・本人確認・都道府県など）を控える。
-- 画面には出さない。読めるのは管理者だけ。商品ページの公開情報だけで、氏名・番地・電話番号は入れない。
create table if not exists app.purchase_sellers (
  site text not null check (site in ('auctions','mercari','flea','rakuma')),
  marketplace_item_id text not null check (marketplace_item_id ~ '^([a-z]?[0-9]{8,11}|[0-9a-f]{32})$'),
  status text not null default 'pending' check (status in ('pending','ok','missing')),
  seller_id text check (length(seller_id) <= 100),
  seller_name text check (length(seller_name) <= 200),
  profile_url text check (length(profile_url) <= 500),
  rating_total integer,
  rating_good_percent numeric(5,2),
  rating_score numeric(3,1),
  identity_verified boolean,
  is_store boolean,
  prefecture text check (length(prefecture) <= 20),
  details jsonb not null default '{}'::jsonb,
  purchased_at date,
  attempts smallint not null default 0,
  claimed_at timestamptz,
  captured_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (site, marketplace_item_id)
);
comment on table app.purchase_sellers is '仕入れた商品の出品者の控え（裏の記録・画面には出さない）。在庫とは site と商品IDで結ぶ';
create index if not exists purchase_sellers_seller_idx on app.purchase_sellers (site, seller_id);
create index if not exists purchase_sellers_pending_idx on app.purchase_sellers (site, purchased_at desc) where status = 'pending';

alter table app.purchase_sellers enable row level security;
revoke all on app.purchase_sellers from public, anon, authenticated;
grant select on app.purchase_sellers to authenticated;
drop policy if exists purchase_sellers_admin_read on app.purchase_sellers;
create policy purchase_sellers_admin_read on app.purchase_sellers
  for select to authenticated using ((select app.is_admin()));

-- 在庫・仕入れリスト・予備の「商品ID」から、商品ページを開けるIDを取り出す。
-- 1つの欄に2つ書いてあることがある。サイトの名前と違うIDが入っていることもあるので、IDの形で見分ける。
create or replace function app.purchase_seller_sources()
returns table (site text, marketplace_item_id text, purchased_at date)
language sql stable set search_path to '' as $$
  with src as (
    select marketplace::text as m, lower(marketplace_item_id) as raw, purchased_at from app.items where marketplace_item_id is not null
    union all
    select marketplace, lower(marketplace_item_id), purchased_at from app.marketplace_purchase_drafts where marketplace_item_id is not null
    union all
    select marketplace::text, lower(marketplace_item_id), null::date from app.spare_accessories where marketplace_item_id is not null
  ), ids as (
    select src.m, src.purchased_at, r.hit[1] as id
    from src cross join lateral regexp_matches(src.raw, '(?<![a-z0-9-])([a-z]?[0-9]{8,11}|[0-9a-f]{32})(?![a-z0-9-])', 'g') as r(hit)
    where src.m in ('ヤフオク','メルカリ','ヤフフリ','PayPayフリマ','ラクマ','Amazon返品')
  ), sorted as (
    select case
        when id ~ '^m[0-9]{11}$' then 'mercari'
        when id ~ '^z[0-9]{9}$' then 'flea'
        when id ~ '^[a-z][0-9]{9,10}$' then 'auctions'
        when id ~ '^[0-9]{10}$' and m = 'ヤフオク' then 'auctions'
        when id ~ '^[0-9a-f]{32}$' and m = 'ラクマ' then 'rakuma'
      end as site, id, purchased_at
    from ids
  )
  select s.site, s.id, max(s.purchased_at) from sorted s where s.site is not null group by s.site, s.id;
$$;
revoke all on function app.purchase_seller_sources() from public, anon, authenticated;

-- 次に読む商品を渡す。複数のChromeが同時に頼んでも、1サイトにつき4分に1回・最大15件だけ。
create or replace function app.purchase_seller_claim(p_site text, p_limit integer default 10)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_result jsonb;
begin
  if not (auth.uid() is not null and app.is_admin()) then raise exception '管理者認証が必要です'; end if;
  if p_site is null or p_site not in ('auctions','mercari','flea','rakuma') then raise exception '取得対象が不正です'; end if;
  if not pg_try_advisory_xact_lock(hashtextextended('purchase_seller_claim:' || p_site, 0)) then return '[]'::jsonb; end if;
  if exists (select 1 from app.purchase_sellers s where s.site = p_site and s.claimed_at > now() - interval '4 minutes') then return '[]'::jsonb; end if;

  insert into app.purchase_sellers (site, marketplace_item_id, purchased_at)
    select x.site, x.marketplace_item_id, x.purchased_at from app.purchase_seller_sources() x where x.site = p_site
    on conflict (site, marketplace_item_id) do nothing;

  with picked as (
    select s.marketplace_item_id from app.purchase_sellers s
    where s.site = p_site and s.status = 'pending' and s.attempts < 5
      and (s.claimed_at is null or s.claimed_at < now() - interval '6 hours')
    order by s.attempts, s.purchased_at desc nulls last, s.marketplace_item_id
    limit greatest(1, least(coalesce(p_limit, 10), 15))
  ), claimed as (
    update app.purchase_sellers s set claimed_at = now(), attempts = s.attempts + 1
    from picked p where s.site = p_site and s.marketplace_item_id = p.marketplace_item_id
    returning s.marketplace_item_id
  )
  select coalesce(jsonb_agg(c.marketplace_item_id), '[]'::jsonb) into v_result from claimed c;
  return v_result;
end;
$$;
revoke all on function app.purchase_seller_claim(text, integer) from public, anon;
grant execute on function app.purchase_seller_claim(text, integer) to authenticated;

-- 読んだ結果を控える。渡した（claimした）商品だけ。商品ページが無くなっていたら missing。
create or replace function app.purchase_seller_record(p_site text, p_item_id text, p_seller jsonb)
returns boolean language plpgsql security definer set search_path to '' as $$
begin
  if not (auth.uid() is not null and app.is_admin()) then raise exception '管理者認証が必要です'; end if;
  if jsonb_typeof(p_seller) is distinct from 'object' or length(p_seller::text) > 6000 then raise exception '出品者の情報が不正です'; end if;
  if p_seller ->> 'missing' = 'true' then
    update app.purchase_sellers set status = 'missing', captured_at = now()
      where site = p_site and marketplace_item_id = p_item_id and status = 'pending' and claimed_at is not null;
    return found;
  end if;
  if nullif(btrim(p_seller ->> 'id'), '') is null then raise exception '出品者IDがありません'; end if;
  update app.purchase_sellers set status = 'ok', captured_at = now(),
      seller_id = btrim(p_seller ->> 'id'),
      seller_name = nullif(btrim(p_seller ->> 'name'), ''),
      profile_url = nullif(p_seller ->> 'profileUrl', ''),
      rating_total = (p_seller ->> 'ratingTotal')::integer,
      rating_good_percent = (p_seller ->> 'ratingGoodPercent')::numeric,
      rating_score = (p_seller ->> 'ratingScore')::numeric,
      identity_verified = (p_seller ->> 'identityVerified')::boolean,
      is_store = (p_seller ->> 'isStore')::boolean,
      prefecture = nullif(btrim(p_seller ->> 'prefecture'), ''),
      details = case when jsonb_typeof(p_seller -> 'details') = 'object' then p_seller -> 'details' else '{}'::jsonb end
    where site = p_site and marketplace_item_id = p_item_id and status = 'pending' and claimed_at is not null;
  return found;
end;
$$;
revoke all on function app.purchase_seller_record(text, text, jsonb) from public, anon;
grant execute on function app.purchase_seller_record(text, text, jsonb) to authenticated;
