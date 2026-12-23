-- 2026-12-23 ユーザー指示：Amazonの返品の取り込みを本当に1時間ごとにする。
-- これまでは毎時15分に動いても、その日に1回完了すると翌日まで新しいレポートを頼まなかった（1日1回）。
-- 日付による止めをなくし、毎時15分の実行のたびに「前の回に頼んだレポートを受け取る→すぐ次を頼む」ようにする
-- （受け取りと頼みを1回の実行で行うのは Edge関数 amazon-fba-returns 側）。Amazonへの依頼は1時間に1回のまま。
create or replace function app.claim_amazon_fba_return_sync(p_account_id text)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  today date := (now() at time zone 'Asia/Tokyo')::date;
  job app.amazon_fba_return_sync;
begin
  insert into app.amazon_fba_return_sync(account_id, import_from)
  values(p_account_id,today-7) on conflict (account_id) do nothing;
  update app.amazon_fba_return_sync
  set lease_id=gen_random_uuid(),lease_until=clock_timestamp()+interval '5 minutes'
  where account_id=p_account_id and coalesce(lease_until,'-infinity')<=clock_timestamp()
    and coalesce(retry_at,'-infinity')<=clock_timestamp()
    -- 頼んだレポートがあれば受け取り、なければ新しく頼む。頼んだあとは受け取るまで次を頼まないので、
    -- Amazonへの依頼は実行1回につき多くても1回（毎時15分の実行なら1時間に1回）。
  returning * into job;
  if not found then return null; end if;
  return jsonb_build_object('lease_id',job.lease_id,'report_id',job.report_id,'requested_at',job.requested_at,
    'import_from',job.import_from,'report_from',today-30,'today',today);
end;
$function$;
