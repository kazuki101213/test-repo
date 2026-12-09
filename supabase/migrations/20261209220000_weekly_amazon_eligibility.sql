-- 2026-12-09 ユーザー指示：Sony・Sharp・Panasonic・東芝の商品リストの商品で、Amazonに出品できないものを
-- 1週間に1回確かめ、出品できないものは「通知なし」（notify_muted）にチェックを付ける（フリマウォッチの通知から外す）。
-- ・Edge関数 amazon-catalog-estimate（定期実行、mode=eligibility）が、7日以上確かめていない商品を少しずつ Amazon2 で確かめる。
--   Amazon1 は出品可否のAPIの権限が無く（403）判定できないため使わない。中古「非常に良い」で判定（商品ページの出品○×と同じ）。
-- ・出品できない → 通知なしにチェック（まだ付いていないときだけ）＋管理アプリのお知らせに1回出す。
-- ・出品できる → 何も変えない（通知なしを外すことはしない。指示の範囲外）。
-- ・Amazonから返事が無い（エラー）→ 変えずに、1日後にもう一度確かめる。

alter table app.products add column if not exists amazon_eligibility_checked_at timestamptz;
alter table app.products add column if not exists amazon_eligibility_reason text;
comment on column app.products.amazon_eligibility_checked_at is '毎週の出品可否の確認（Amazon2）を最後にした日時。4社（Sony・Sharp・Panasonic・東芝）の商品だけ。';
comment on column app.products.amazon_eligibility_reason is '毎週の出品可否の確認の結果。null＝出品できる、それ以外＝出品できない理由（ブランド申請・出品不可・ASINなし など）。';

-- 対象のメーカー（表記ゆれ・「SONY ヘッドホン」のような後ろの言葉も含む）
create or replace function app.is_weekly_eligibility_maker(p_maker text)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_maker, '') ilike any (array['%sony%','%ソニー%','%sharp%','%シャープ%','%panasonic%','%パナソニック%','%toshiba%','%東芝%'])
$$;

-- 確かめる商品：使っている・ASINがある・4社・7日以上確かめていない（同じASINは1回だけ）
create or replace function app.amazon_eligibility_targets(p_limit integer)
returns table(asin text) language sql stable security definer set search_path = '' as $$
  select t.asin from (
    select btrim(p.asin) asin, min(p.amazon_eligibility_checked_at) checked, min(p.product_no) no
      from app.products p
     where p.is_active and coalesce(btrim(p.asin), '') ~ '^[A-Z0-9]{10}$'
       and app.is_weekly_eligibility_maker(p.maker)
     group by btrim(p.asin)
    having bool_or(p.amazon_eligibility_checked_at is null or p.amazon_eligibility_checked_at < now() - interval '7 days')
  ) t
  order by t.checked nulls first, t.no
  limit greatest(1, least(p_limit, 100))
$$;
revoke all on function app.amazon_eligibility_targets(integer) from public, anon, authenticated;
grant execute on function app.amazon_eligibility_targets(integer) to service_role;

-- 結果を残す。p_ok=null はAmazonから返事が無かったとき（1日後にもう一度）。返り値は新しく通知なしにした商品の数。
create or replace function app.save_amazon_eligibility(p_asin text, p_ok boolean, p_reason text)
returns integer language plpgsql security definer set search_path = '' as $$
declare muted integer := 0; r record;
begin
  if coalesce(btrim(p_asin), '') !~ '^[A-Z0-9]{10}$' then raise exception 'ASINの形が違います' using errcode = '22023'; end if;
  if p_ok is null then
    update app.products set amazon_eligibility_checked_at = now() - interval '6 days'
     where is_active and btrim(asin) = btrim(p_asin) and app.is_weekly_eligibility_maker(maker);
    return 0;
  end if;
  update app.products set amazon_eligibility_checked_at = now(),
         amazon_eligibility_reason = case when p_ok then null else coalesce(nullif(left(btrim(p_reason), 40), ''), '出品不可') end
   where is_active and btrim(asin) = btrim(p_asin) and app.is_weekly_eligibility_maker(maker);
  if not p_ok then
    for r in
      update app.products set notify_muted = true
       where is_active and btrim(asin) = btrim(p_asin) and app.is_weekly_eligibility_maker(maker) and not notify_muted
      returning product_no, model_no
    loop
      muted := muted + 1;
      perform app.record_sale_notice(jsonb_build_array('weekly-eligibility', btrim(p_asin), r.product_no, to_char(now(), 'YYYY-MM-DD'))::text, null,
        left('商品リスト ' || coalesce(r.product_no::text, '') || ' ' || coalesce(r.model_no, '') || ' はAmazon2で出品できない（'
          || coalesce(nullif(left(btrim(p_reason), 40), ''), '出品不可') || '）ため、通知なしにしました', 250));
    end loop;
  end if;
  return muted;
end $$;
revoke all on function app.save_amazon_eligibility(text, boolean, text) from public, anon, authenticated;
grant execute on function app.save_amazon_eligibility(text, boolean, text) to service_role;

-- 1日1回の点検：毎週の確認が止まっていないか（9日以上確かめていない商品があれば、週に1回知らせる）
create or replace function app.check_weekly_eligibility_health()
returns integer language plpgsql security definer set search_path = '' as $$
declare stale integer;
begin
  select count(*) into stale from app.products p
   where p.is_active and coalesce(btrim(p.asin), '') ~ '^[A-Z0-9]{10}$' and app.is_weekly_eligibility_maker(p.maker)
     and coalesce(p.amazon_eligibility_checked_at, timestamptz '2026-12-09 15:00+09') < now() - interval '9 days';
  if stale > 0 and app.record_sale_notice(jsonb_build_array('weekly-eligibility-health', to_char(now(), 'IYYY-IW'))::text, null,
       '毎週の出品可否の確認（Sony・Sharp・Panasonic・東芝）が済んでいない商品が ' || stale || ' 件あります') then
    return 1;
  end if;
  return 0;
end $$;
revoke all on function app.check_weekly_eligibility_health() from public, anon, authenticated;

do $$ begin perform cron.unschedule(jobid) from cron.job where jobname = 'weekly-eligibility-health'; end $$;
select cron.schedule('weekly-eligibility-health', '40 0 * * *', $cmd$ select app.check_weekly_eligibility_health(); $cmd$);

-- 30分ごとに最大40件ずつ（7日たった商品だけなので、ふだんは何もしない）
do $$ begin perform cron.unschedule(jobid) from cron.job where jobname = 'weekly-amazon-eligibility'; end $$;
select cron.schedule('weekly-amazon-eligibility', '*/30 * * * *', $cmd$
  with config as (
    select (select decrypted_secret from vault.decrypted_secrets where name='delivery_push_project_url') project_url,
           (select decrypted_secret from vault.decrypted_secrets where name='amazon_daily_sync_token') token
  )
  select net.http_post(
    url := rtrim(project_url,'/') || '/functions/v1/amazon-catalog-estimate',
    headers := jsonb_build_object('Content-Type','application/json','x-amazon-cron-token',token),
    body := '{"mode":"eligibility","limit":40}'::jsonb,
    timeout_milliseconds := 120000
  ) from config where project_url is not null and token is not null;
$cmd$);
