-- 2026-12-24 ユーザー指示：定形外郵便・普通郵便は「追跡番号の欄」に「定形外郵便（氏名、住所）」を入れるルール。
-- これまでは追跡番号の欄（tracking_no）を空のままにし、専用の列だけに入れて画面で組み立てて見せていた（画面とデータでルールが分かれていた）。
-- 追跡番号の欄そのものに同じ文を入れ、画面・検索・巡回・期限の判定がすべて同じ欄を見るようにする。

create or replace function app.untracked_postage_label(p_method text, p_name text, p_city text, p_account text)
returns text language sql immutable set search_path to 'pg_catalog' as $$
  select case
    when nullif(btrim(p_method),'') is null then null
    when nullif(btrim(p_name),'') is not null and nullif(btrim(p_city),'') is not null
      then btrim(p_method)||'（'||btrim(p_name)||'、'||btrim(p_city)||'）'
    else btrim(p_method)||'（'||coalesce(nullif(btrim(p_account),''),nullif(btrim(p_name),''),'未取得')||'）'
  end
$$;
revoke all on function app.untracked_postage_label(text,text,text,text) from public, anon;
grant execute on function app.untracked_postage_label(text,text,text,text) to authenticated;

create or replace function app.record_untracked_shipping_sender(p_marketplace_item_id text, p_account_label text, p_sender_name text, p_sender_prefecture_city text, p_shipping_method text)
 returns jsonb
 language plpgsql
 set search_path to 'pg_catalog', 'app'
as $function$
declare
  v_item app.items%rowtype;
  v_count integer;
  v_name text := nullif(btrim(p_sender_name), '');
  v_city text := nullif(btrim(p_sender_prefecture_city), '');
  v_label text;
  v_tracking text;
begin
  if current_user <> 'postgres' and (auth.uid() is null or not app.is_admin()) then
    raise exception '管理者認証が必要です' using errcode = '42501';
  end if;
  if p_account_label not in ('ヤフオク1', 'ヤフオク2', '利用者提供画像')
    or p_shipping_method not in ('定形外郵便', '普通郵便')
    or v_name is null or length(v_name) > 100 or v_name ~ E'[\\r\\n]'
    or v_city is null or length(v_city) > 40
    or v_city !~ '^(北海道|東京都|京都府|大阪府|.{2,3}県)[^0-9０-９]{1,15}(市|区|町|村)$' then
    raise exception '追跡番号なし郵便の発送者情報が不正です' using errcode = '22023';
  end if;

  select count(*)::integer into v_count
  from app.items where marketplace = 'ヤフオク' and marketplace_item_id = p_marketplace_item_id;
  if v_count <> 1 then
    return jsonb_build_object('result', case when v_count = 0 then 'not_found' else 'ambiguous' end, 'count', v_count);
  end if;

  select * into v_item from app.items
  where marketplace = 'ヤフオク' and marketplace_item_id = p_marketplace_item_id
  for update;

  v_label := app.untracked_postage_label(p_shipping_method, v_name, v_city, v_item.untracked_sender_account);
  v_tracking := nullif(btrim(v_item.tracking_no), '');
  if (v_tracking is not null and v_tracking <> v_label) or v_item.sold_on is not null
    or v_item.status in ('販売済', '返品処理') then
    return jsonb_build_object('result', 'not_eligible', 'sku', v_item.sku);
  end if;
  if (v_item.untracked_sender_name is not null and v_item.untracked_sender_name <> v_name)
    or (v_item.untracked_sender_prefecture_city is not null and v_item.untracked_sender_prefecture_city <> v_city)
    or (v_item.untracked_shipping_method is not null and v_item.untracked_shipping_method <> p_shipping_method) then
    return jsonb_build_object('result', 'conflict', 'sku', v_item.sku);
  end if;
  if v_item.untracked_sender_name = v_name and v_item.untracked_sender_prefecture_city = v_city
    and v_item.untracked_shipping_method = p_shipping_method and v_tracking = v_label then
    return jsonb_build_object('result', 'already_recorded', 'sku', v_item.sku);
  end if;

  update app.items
  set untracked_sender_name = v_name,
      untracked_sender_prefecture_city = v_city,
      untracked_shipping_method = p_shipping_method,
      tracking_no = v_label
  where id = v_item.id;

  return jsonb_build_object('result', 'recorded', 'sku', v_item.sku, 'tracking_no', v_label);
end
$function$;

create or replace function app.record_untracked_shipping_account(p_marketplace text, p_marketplace_item_id text, p_account_label text, p_sender_account text, p_shipping_method text)
 returns jsonb
 language plpgsql
 set search_path to 'pg_catalog', 'app'
as $function$
declare
  v_item app.items%rowtype;
  v_count integer;
  v_account text := nullif(btrim(p_sender_account), '');
  v_label text;
  v_tracking text;
begin
  if current_user <> 'postgres' and (auth.uid() is null or not app.is_admin()) then
    raise exception '管理者認証が必要です' using errcode = '42501';
  end if;
  if p_marketplace not in ('メルカリ', 'ヤフオク')
    or p_account_label not in ('メルカリ1', 'メルカリ2', 'ヤフオク1', 'ヤフオク2', '利用者提供画像')
    or p_shipping_method not in ('定形外郵便', '普通郵便')
    or v_account is null or length(v_account) > 100 or v_account ~ E'[\\r\\n]' then
    raise exception '追跡番号なし郵便のアカウント名が不正です' using errcode = '22023';
  end if;

  select count(*)::integer into v_count
  from app.items where marketplace::text = p_marketplace and marketplace_item_id = p_marketplace_item_id;
  if v_count <> 1 then
    return jsonb_build_object('result', case when v_count = 0 then 'not_found' else 'ambiguous' end, 'count', v_count);
  end if;

  select * into v_item from app.items
  where marketplace::text = p_marketplace and marketplace_item_id = p_marketplace_item_id
  for update;

  v_label := app.untracked_postage_label(p_shipping_method, v_item.untracked_sender_name, v_item.untracked_sender_prefecture_city, v_account);
  v_tracking := nullif(btrim(v_item.tracking_no), '');
  if (v_tracking is not null and v_tracking <> v_label) or v_item.sold_on is not null
    or v_item.status in ('販売済', '返品処理') then
    return jsonb_build_object('result', 'not_eligible', 'sku', v_item.sku);
  end if;
  if (v_item.untracked_shipping_method is not null and v_item.untracked_shipping_method <> p_shipping_method)
    or (v_item.untracked_sender_account is not null and v_item.untracked_sender_account <> v_account) then
    return jsonb_build_object('result', 'conflict', 'sku', v_item.sku);
  end if;
  if v_item.untracked_shipping_method = p_shipping_method and v_item.untracked_sender_account = v_account and v_tracking = v_label then
    return jsonb_build_object('result', 'already_recorded', 'sku', v_item.sku);
  end if;

  update app.items
  set untracked_shipping_method = p_shipping_method,
      untracked_sender_account = v_account,
      tracking_no = v_label
  where id = v_item.id;

  return jsonb_build_object('result', 'recorded', 'sku', v_item.sku, 'tracking_no', v_label);
end
$function$;

-- 今ある定形外・普通郵便の在庫：追跡番号の欄に同じ文を入れる。
-- 追跡番号の記録日時は、定形外として記録した日時（履歴の最初の記録）にそろえる。
create table if not exists app.backup_20261224_untracked_tracking_no as
  select id, sku, status, tracking_no, untracked_shipping_method, untracked_sender_name,
         untracked_sender_prefecture_city, untracked_sender_account, now() as backed_up_at
  from app.items where untracked_shipping_method is not null;
revoke all on app.backup_20261224_untracked_tracking_no from public, anon, authenticated;

insert into app.item_tracking_recordings(item_id, recorded_at)
select i.id, coalesce((select min(a.created_at) from app.audit_log a
                       where a.table_name='items' and a.row_id=i.id
                         and (a.new_data->>'untracked_shipping_method') is not null), clock_timestamp())
from app.items i
where i.untracked_shipping_method in ('定形外郵便','普通郵便')
  and nullif(btrim(i.tracking_no),'') is null
on conflict (item_id) do nothing;

update app.items i
set tracking_no = app.untracked_postage_label(i.untracked_shipping_method, i.untracked_sender_name,
                                               i.untracked_sender_prefecture_city, i.untracked_sender_account)
where i.untracked_shipping_method in ('定形外郵便','普通郵便')
  and nullif(btrim(i.tracking_no),'') is null;
