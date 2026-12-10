-- ヤフオクのまとめて取引で「送料を連絡してください」のまま止まっている取引を、管理者に通知する（2026-12-11 ユーザー指示）。
-- 拡張機能（フリマ取引サポート）の毎日1時の販売確認が「出品終了分」の一覧でこの表示を見つけたら呼ぶ。
-- 送料の連絡そのものは落札者への取引連絡なので、自動ではしない。通知は同じ取引につき1日1回。
create or replace function app.extension_report_shipping_fee_contact(
  p_account_id text,
  p_external_id text,
  p_serial text
) returns boolean
language plpgsql
security definer
set search_path to ''
as $$
declare
  label text;
  serial text := nullif(lower(btrim(coalesce(p_serial, ''))), '');
  external_id text := lower(btrim(coalesce(p_external_id, '')));
  item_serial text;
begin
  if auth.uid() is null or not app.is_admin() then
    raise exception '管理者認証が必要です' using errcode = '42501';
  end if;
  label := case p_account_id when 'auctions-1' then 'ヤフオク1' when 'auctions-2' then 'ヤフオク2' end;
  if label is null or external_id !~ '^([a-z][0-9]{6,12}|[0-9]{8,12})$' or (serial is not null and serial !~ '^[0-9]{1,6}[a-z]{0,2}$') then
    raise exception '送料連絡待ちの報告内容が不正です' using errcode = '22023';
  end if;

  select i.lot_seq::text
    into item_serial
    from app.items i
   where lower(i.marketplace_item_id) = external_id
     and not coalesce(i.is_accessory, false)
   order by i.created_at desc
   limit 1;

  return app.record_sale_notice(
    jsonb_build_array('shipping-fee-contact', p_account_id, external_id,
      ((now() at time zone 'Asia/Tokyo')::date)::text)::text,
    null,  -- 売れました通知・売上の集計と混ざらないよう、商品には結び付けない
    label || '【' || coalesce(item_serial, serial, '番号不明') || '】送料を連絡してください（まとめて取引）。'
      || 'ヤフオクの取引画面で送料を連絡すると、落札者が支払えます。商品ID ' || external_id);
end
$$;

revoke all on function app.extension_report_shipping_fee_contact(text, text, text) from public, anon;
grant execute on function app.extension_report_shipping_fee_contact(text, text, text) to authenticated;
