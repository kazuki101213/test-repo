-- 2026-12-19 ユーザー指示「Mercari Shopと楽天をやってください。Rakumaも、今後の仕入れのやつは入れるように」。
-- 仕入れ先の控え（app.purchase_sellers）に、メルカリShops（注文番号）と楽天（注文番号）を足す。
-- ラクマは注文番号で登録した分も、商品URLの欄から商品ページのIDを拾う。
-- メルカリShopsの注文画面は買ったアカウントでしか開けないので、アカウントを覚えておく。
alter table app.purchase_sellers add column if not exists account_id text;
alter table app.purchase_sellers drop constraint if exists purchase_sellers_site_check;
alter table app.purchase_sellers add constraint purchase_sellers_site_check
  check (site in ('auctions','mercari','flea','rakuma','mercari_shops','rakuten'));
alter table app.purchase_sellers drop constraint if exists purchase_sellers_marketplace_item_id_check;
alter table app.purchase_sellers add constraint purchase_sellers_marketplace_item_id_check check (case site
  when 'mercari_shops' then marketplace_item_id ~ '^[A-Za-z0-9]{16,40}$'
  when 'rakuten' then marketplace_item_id ~ '^([0-9]{6}-[0-9]{8}-[0-9]{10}|[0-9]{24})$'
  else marketplace_item_id ~ '^([a-z]?[0-9]{8,11}|[0-9a-f]{32})$' end);

drop function if exists app.purchase_seller_claim(text, integer);
drop function if exists app.purchase_seller_sources();
create function app.purchase_seller_sources()
returns table (site text, marketplace_item_id text, purchased_at date, account_id text)
language sql stable set search_path to '' as $$
  with src as (
    select marketplace::text as m, btrim(marketplace_item_id) as raw, marketplace_url as url, purchased_at, purchase_account_id::text as account from app.items
    union all
    select marketplace, btrim(marketplace_item_id), marketplace_url, purchased_at,
      case account_label when 'メルカリ1' then 'mercari-1' when 'メルカリ2' then 'mercari-2' end
    from app.marketplace_purchase_drafts
    union all
    select marketplace::text, btrim(marketplace_item_id), null, null::date, purchase_account_id::text from app.spare_accessories
  ), ids as (
    select src.m, src.purchased_at, r.hit[1] as id
    from src cross join lateral regexp_matches(lower(src.raw), '(?<![a-z0-9-])([a-z]?[0-9]{8,11}|[0-9a-f]{32})(?![a-z0-9-])', 'g') as r(hit)
    where src.m in ('ヤフオク','メルカリ','ヤフフリ','PayPayフリマ','ラクマ','Amazon返品')
  ), sorted as (
    select case
        when id ~ '^m[0-9]{11}$' then 'mercari'
        when id ~ '^z[0-9]{9}$' then 'flea'
        when id ~ '^[a-z][0-9]{9,10}$' then 'auctions'
        when id ~ '^[0-9]{10}$' and m = 'ヤフオク' then 'auctions'
        when id ~ '^[0-9a-f]{32}$' and m = 'ラクマ' then 'rakuma'
      end as site, id, purchased_at, null::text as account
    from ids
    union all
    -- ラクマ：番号が注文番号でも、商品URL（item.fril.jp/<32桁>）があれば商品ページを見られる。
    select 'rakuma', substring(url from 'https://item\.fril\.jp/([0-9a-f]{32})'), purchased_at, null
    from src where m = 'ラクマ' and url ~ 'https://item\.fril\.jp/[0-9a-f]{32}'
    union all
    -- メルカリShops：注文番号。大文字と小文字を区別するのでそのまま使う。
    select 'mercari_shops', raw, purchased_at, account
    from src where m = 'メルカリ' and raw ~ '^[A-Za-z0-9]{20,24}$' and raw ~ '[A-Z]' and raw ~ '[a-z]'
    union all
    -- 楽天：注文番号の先頭6桁がお店の番号。
    select 'rakuten', raw, purchased_at, null
    from src where m = '楽天' and raw ~ '^([0-9]{6}-[0-9]{8}-[0-9]{10}|[0-9]{24})$'
  )
  select s.site, s.id, max(s.purchased_at), max(s.account) from sorted s where s.site is not null group by s.site, s.id;
$$;
revoke all on function app.purchase_seller_sources() from public, anon, authenticated;

create function app.purchase_seller_claim(p_site text, p_limit integer default 10, p_account text default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_result jsonb;
begin
  if not (auth.uid() is not null and app.is_admin()) then raise exception '管理者認証が必要です'; end if;
  if p_site is null or p_site not in ('auctions','mercari','flea','rakuma','mercari_shops','rakuten') then raise exception '取得対象が不正です'; end if;
  if p_site = 'mercari_shops' and p_account is null then raise exception 'アカウントが必要です'; end if;
  if not pg_try_advisory_xact_lock(hashtextextended('purchase_seller_claim:' || p_site, 0)) then return '[]'::jsonb; end if;
  if exists (select 1 from app.purchase_sellers s where s.site = p_site and s.claimed_at > now() - interval '4 minutes') then return '[]'::jsonb; end if;

  insert into app.purchase_sellers (site, marketplace_item_id, purchased_at, account_id)
    select x.site, x.marketplace_item_id, x.purchased_at, x.account_id from app.purchase_seller_sources() x where x.site = p_site
    on conflict (site, marketplace_item_id) do update set account_id = excluded.account_id, attempts = 0, claimed_at = null
      where purchase_sellers.account_id is null and excluded.account_id is not null;

  with picked as (
    select s.marketplace_item_id from app.purchase_sellers s
    where s.site = p_site and s.status = 'pending' and s.attempts < 5
      and (s.claimed_at is null or s.claimed_at < now() - interval '6 hours')
      and (p_site <> 'mercari_shops' or s.account_id is null or s.account_id = p_account)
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
revoke all on function app.purchase_seller_claim(text, integer, text) from public, anon;
grant execute on function app.purchase_seller_claim(text, integer, text) to authenticated;
