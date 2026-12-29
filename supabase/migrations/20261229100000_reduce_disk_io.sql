-- 2026-12-29 ユーザー指示「1日の枠を減らすために考えて」→「3つとも直す」。
-- データベースの読み書きを減らす（画面側の直しは packages/shared/src/pollWhileInUse.ts）。

-- 1) ダッシュボードの集計：裏での計算し直しをやめる。
--    3分ごとに1日約480回（1回平均6.6秒）計算していたが、画面で読まれるのは1日約37回分だった。
--    画面は今までどおり15分以内の結果があればそのまま使い、なければその場で1回だけ計算する（read_dashboard_cached は変えない）。
--    戻すとき：20261202130000 の最後の cron.schedule をもう一度実行する。
select cron.unschedule(jobid) from cron.job where jobname = 'dashboard-cache-refresh';

-- 2) 仕入れ先（出品者）の控え：新しい仕入れを探す全件の読み直しを、サイトごと・1日約2,000回から、全サイトまとめて1時間に1回にする。
--    控え待ちの商品を渡す部分は毎回今までどおり。控えに載るのは最大1時間遅くなる。
create table app.purchase_seller_scan (
  id boolean primary key default true check (id),
  scanned_at timestamptz not null
);
comment on table app.purchase_seller_scan is '仕入れ先の控えのもと（在庫・仕入れリスト・予備）を最後に読み直した時刻。1行だけ';
alter table app.purchase_seller_scan enable row level security;
revoke all on app.purchase_seller_scan from public, anon, authenticated;

create or replace function app.purchase_seller_claim(p_site text, p_limit integer default 10, p_account text default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_result jsonb;
begin
  if not (auth.uid() is not null and app.is_admin()) then raise exception '管理者認証が必要です'; end if;
  if p_site is null or p_site not in ('auctions','mercari','flea','rakuma','mercari_shops','rakuten') then raise exception '取得対象が不正です'; end if;
  if p_site = 'mercari_shops' and p_account is null then raise exception 'アカウントが必要です'; end if;
  if not pg_try_advisory_xact_lock(hashtextextended('purchase_seller_claim:' || p_site, 0)) then return '[]'::jsonb; end if;
  if exists (select 1 from app.purchase_sellers s where s.site = p_site and s.claimed_at > now() - interval '4 minutes') then return '[]'::jsonb; end if;

  -- 全件の読み直しは1時間に1回、1つの処理だけ。ほかの処理は待たずに、今ある控え待ちから渡す。
  if not exists (select 1 from app.purchase_seller_scan c where c.scanned_at > now() - interval '1 hour')
    and pg_try_advisory_xact_lock(hashtextextended('purchase_seller_scan', 0))
    and not exists (select 1 from app.purchase_seller_scan c where c.scanned_at > now() - interval '1 hour') then
    -- 変わらない行は書き込みの対象から外す（on conflict は、書き換えない行にも鍵をかけて書き込みを起こすため）。
    insert into app.purchase_sellers (site, marketplace_item_id, purchased_at, account_id)
      select x.site, x.marketplace_item_id, x.purchased_at, x.account_id from app.purchase_seller_sources() x
      where not exists (select 1 from app.purchase_sellers s
        where s.site = x.site and s.marketplace_item_id = x.marketplace_item_id
          and (s.account_id is not null or x.account_id is null))
      on conflict (site, marketplace_item_id) do update set account_id = excluded.account_id, attempts = 0, claimed_at = null
        where purchase_sellers.account_id is null and excluded.account_id is not null;
    insert into app.purchase_seller_scan (id, scanned_at) values (true, now())
      on conflict (id) do update set scanned_at = excluded.scanned_at;
  end if;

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
