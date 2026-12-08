-- 2026-12-08 ユーザー指示「また上限に達したら教えて」：
-- フリマウォッチの通知（ntfy.sh、登録なしで1つのIPから1日250通まで）が上限に達したら、
-- 管理アプリのお知らせ（プッシュ通知）で管理者に知らせる。ntfy が止まっていても届く経路。
-- 日付（日本時間の今日）と時刻はDBで決める。同じ日に何度呼ばれても知らせるのは1回だけ
-- （sale_notices の UNIQUE (source_key) と record_sale_notice の on conflict do nothing で重複を防ぐ）。
-- p_reset_at：ntfy.sh が返す「上限から戻る時刻」（UNIXの秒）。分からなければ null。
create or replace function app.watch_report_ntfy_limit(p_reset_at bigint)
returns boolean
language plpgsql
security definer
set search_path to ''
as $function$
declare
  today date := (now() at time zone 'Asia/Tokyo')::date;
  reset_text text := '';
begin
  if auth.uid() is null or not app.is_admin() then
    raise exception '管理者だけが使えます' using errcode = '42501';
  end if;
  if p_reset_at is not null and p_reset_at between extract(epoch from now())::bigint
                                                and extract(epoch from now() + interval '2 days')::bigint then
    reset_text := to_char(to_timestamp(p_reset_at) at time zone 'Asia/Tokyo', 'FMMM/FMDD HH24:MI') || 'ごろに戻ります。';
  end if;
  return app.record_sale_notice(
    jsonb_build_array('watch-ntfy-limit', today::text)::text, null,
    'フリマウォッチの通知が1日の上限（250通）に達し、'
      || to_char(now() at time zone 'Asia/Tokyo', 'HH24:MI') || 'から送れていません。'
      || reset_text || '送れなかった通知は戻ってから送り直します');
end
$function$;

revoke all on function app.watch_report_ntfy_limit(bigint) from public, anon, authenticated, service_role;
grant execute on function app.watch_report_ntfy_limit(bigint) to authenticated;
