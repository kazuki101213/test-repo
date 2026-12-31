-- 2026-12-31 ユーザー指示：Amazonの手数料が経費に入らなかった時は、管理アプリの通知で知らせる。
-- 12/4から約1か月、登録に失敗しても誰にも知らせが出なかったため。
--
-- 毎朝9:35に、まず登録をやり直し、それでも残った時だけ知らせる（夜中には鳴らさない）。
-- 同じ理由では週1回まで。明細を取れているアカウント（振込の記録があるもの）だけを見るので、
-- 接続を断られているAmazon1では鳴らない。
create function app.check_amazon_fee_health()
returns integer language plpgsql security definer set search_path to '' as $function$
declare
  sent integer := 0;
  week constant text := to_char(now() at time zone 'Asia/Tokyo', 'IYYY-IW');
  r record;
begin
  begin
    perform app.apply_pending_amazon_fees();
  exception when others then
    raise warning 'Amazon fee expenses failed: % %', sqlstate, sqlerrm;
  end;

  for r in
    select a.account_label, count(*) n, sum(-v.amount) total
      from (select distinct account_key, account_label from app.amazon_payout_groups) a
      join app.v_amazon_unreflected_payments v on v.account_key = a.account_key
     where v.transaction_type = 'ServiceFee'
        or (v.transaction_type = 'ShippingService' and v.description = 'LabmanLabelPurchase' and v.amount < 0)
     group by a.account_label
  loop
    if app.record_sale_notice(jsonb_build_array('amazon-fee-health', 'unbooked', r.account_label, week)::text, null,
      r.account_label || 'の手数料 ' || r.n || '件（合計' || coalesce(to_char(r.total, 'FM999,999,990'), '不明') || '円）を、経費に自動で入れられませんでした') then
      sent := sent + 1;
    end if;
  end loop;

  for r in
    select a.account_label, max(t.fetched_at) last_at
      from (select distinct account_key, account_label from app.amazon_payout_groups) a
      join app.amazon_payment_transactions t on t.account_key = a.account_key
     group by a.account_label having max(t.fetched_at) < now() - interval '26 hours'
  loop
    if app.record_sale_notice(jsonb_build_array('amazon-fee-health', 'stopped', r.account_label, week)::text, null,
      r.account_label || 'の明細の取り込みが止まっています（最後 ' || to_char(r.last_at at time zone 'Asia/Tokyo', 'MM/DD HH24:MI')
        || '）。手数料が経費に入りません') then
      sent := sent + 1;
    end if;
  end loop;
  return sent;
end
$function$;
revoke all on function app.check_amazon_fee_health() from public, anon, authenticated;

-- 日本時間 毎日9:35
select cron.schedule('amazon-fee-health', '35 0 * * *', 'select app.check_amazon_fee_health();');
