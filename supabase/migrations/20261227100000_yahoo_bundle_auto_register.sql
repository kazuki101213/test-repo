-- ヤフオクの「まとめて取引」の組を、巡回で自動登録する（2026-12-27 ユーザー指示「この案で進めて」）。
-- 拡張機能が出品終了分の「この商品でまとめて取引されています（一覧を見る）」から、取引ナビの
-- 「まとめて取引する商品を見る」（/trade/bundle）で組の全商品IDを確かめてから、この関数を呼ぶ。
--  * 代表（p_primary_external_id）＝発送コードが出る商品。残り（p_member_external_ids）＝相手。
--  * 商品IDは seller_listings（同じアカウント・有効）で1件に決まる時だけ使う。
--  * 次の時は登録せず、理由をアプリに知らせる（同じ組・同じ理由は1日1回）：
--    1件に決まらない／キャンセル・状態が違う／3点以上（相手は1点まで：LINEの5通の上限）／
--    別の組に入っている／どちらかの配送コード・LINEの発送依頼がもう出ている（二重・送り漏れを防ぐ）。
--  * 登録した時、片方だけ発送日が入っていれば、もう片方に写す（items_sync_bundle_shipped_on は登録前の発送日を写さないため）。
--    両方に違う発送日が入っていれば変えずに知らせる。
--  * 売上・入金・状態・seller_trade_key は触らない（代表の売上に相手の分が入っているため、相手に売上を重ねない）。
create or replace function app.extension_register_delivery_bundle(
  p_account_id text, p_primary_external_id text, p_member_external_ids text[])
returns text
language plpgsql security definer set search_path = ''
as $function$
declare
  label text;
  primary_ext text := lower(btrim(coalesce(p_primary_external_id, '')));
  member_exts text[];
  ext text;
  primary_item app.items;
  member_item app.items;
  primary_id uuid;
  member_id uuid;
  n integer;
  reason text;
  existing app.delivery_line_bundles;
  day text := ((clock_timestamp() at time zone 'Asia/Tokyo')::date)::text;
  copied text := '';
  notice_key text;
  serials text;
begin
  if auth.uid() is null or not app.is_admin() then
    raise exception '管理者認証が必要です' using errcode = '42501';
  end if;
  label := case p_account_id when 'auctions-1' then 'ヤフオク1' when 'auctions-2' then 'ヤフオク2' end;
  select coalesce(array_agg(distinct lower(btrim(v))), '{}') into member_exts
    from unnest(coalesce(p_member_external_ids, '{}'::text[])) v where btrim(coalesce(v, '')) <> '';
  if label is null or primary_ext !~ '^([a-z][0-9]{6,12}|[0-9]{8,12})$'
     or cardinality(member_exts) = 0 or cardinality(member_exts) > 20
     or primary_ext = any(member_exts)
     or exists(select 1 from unnest(member_exts) v where v !~ '^([a-z][0-9]{6,12}|[0-9]{8,12})$') then
    raise exception 'まとめて取引の報告内容が不正です' using errcode = '22023';
  end if;
  notice_key := jsonb_build_array('bundle-register', p_account_id, primary_ext, day)::text;
  perform pg_advisory_xact_lock(hashtext('bundle-register:' || p_account_id || ':' || primary_ext));

  -- 商品IDから商品を1件に決める（同じアカウント・有効な販売の記録だけ）。
  select count(*), min(l.item_id::text)::uuid into n, primary_id
    from app.seller_listings l where l.account_id = p_account_id and l.channel = 'ヤフオク' and l.active and lower(l.external_id) = primary_ext;
  if n <> 1 then reason := '代表の商品ID ' || primary_ext || ' をアプリの商品1件に決められません'; end if;

  if reason is null and cardinality(member_exts) > 1 then
    reason := (cardinality(member_exts) + 1) || '点のまとめて取引です（自動で組にできるのは2点まで）';
  end if;

  if reason is null then
    ext := member_exts[1];
    select count(*), min(l.item_id::text)::uuid into n, member_id
      from app.seller_listings l where l.account_id = p_account_id and l.channel = 'ヤフオク' and l.active and lower(l.external_id) = ext;
    if n <> 1 then reason := '相手の商品ID ' || ext || ' をアプリの商品1件に決められません';
    elsif member_id = primary_id then reason := '代表と相手が同じ商品になっています';
    end if;
  end if;

  if reason is null then
    -- 配送コードの発行（queue_packed_shipping_code）と同じ行ロックで、確認と登録の間に発行が割り込まないようにする。
    perform 1 from app.items i where i.id in (primary_id, member_id) order by i.id for update;
    select * into primary_item from app.items where id = primary_id;
    select * into member_item from app.items where id = member_id;
    if primary_item.sales_channel <> 'ヤフオク' or member_item.sales_channel <> 'ヤフオク'
       or coalesce(primary_item.sales_account_id, p_account_id) <> p_account_id
       or coalesce(member_item.sales_account_id, p_account_id) <> p_account_id then
      reason := 'アプリの販売先がこのアカウントのヤフオクではありません';
    elsif primary_item.seller_cancelled_at is not null or member_item.seller_cancelled_at is not null
       or primary_item.status not in ('取引中', '販売済') or member_item.status not in ('取引中', '販売済') then
      reason := 'キャンセル済み、または取引中・販売済ではない商品があります';
    end if;
  end if;

  if reason is null then
    select * into existing from app.delivery_line_bundles b where b.member_item_id = member_id;
    if existing.member_item_id is not null and existing.primary_item_id = primary_id then
      return 'unchanged';
    end if;
    if existing.member_item_id is not null
       or exists(select 1 from app.delivery_line_bundles b where b.primary_item_id in (primary_id, member_id) or b.member_item_id = primary_id) then
      reason := '別のまとめて取引の組に入っている商品があります';
    end if;
  end if;

  if reason is null and exists(
      select 1 from app.seller_operations o
       where o.item_id in (primary_id, member_id) and o.kind in ('shipping_code', 'register_package')
         and o.status in ('queued', 'running', 'uncertain', 'succeeded')) then
    reason := '配送コードの発行がもう始まっている商品があります';
  end if;
  if reason is null and exists(
      select 1 from app.delivery_line_outbox o join app.delivery_shipping_tasks t on t.id = o.task_id
       where t.item_id in (primary_id, member_id) and (o.state = 'sent' or o.sent_at is not null)) then
    reason := 'LINEの発送依頼をもう送った商品があります';
  end if;

  if reason is not null then
    select string_agg(i.lot_seq::text, '・' order by i.lot_seq) into serials
      from app.items i where i.id in (primary_id, member_id);
    perform app.record_sale_notice(notice_key || '-refused', null,
      left(label || '【' || coalesce(serials, '番号不明') || '】まとめて取引を自動で組にしませんでした：' || reason
        || '。必要なら手で登録してください。商品ID ' || primary_ext || '＋' || array_to_string(member_exts, '・'), 250));
    return 'refused';
  end if;

  insert into app.delivery_line_bundles(member_item_id, primary_item_id, note)
  values (member_id, primary_id, label || 'まとめて取引 自動登録 ' || to_char((clock_timestamp() at time zone 'Asia/Tokyo')::date, 'MM/DD')
    || '（' || primary_ext || '＋' || member_exts[1] || '）');

  -- 登録前に入っていた発送日を写す（売上・入金・状態は触らない）。
  if primary_item.shipped_on is not null and member_item.shipped_on is null then
    update app.items set shipped_on = primary_item.shipped_on where id = member_id;
    copied := '代表の発送日を相手に写しました';
  elsif member_item.shipped_on is not null and primary_item.shipped_on is null then
    update app.items set shipped_on = member_item.shipped_on where id = primary_id;
    copied := '相手の発送日を代表に写しました';
  elsif primary_item.shipped_on is distinct from member_item.shipped_on then
    perform app.record_sale_notice(notice_key || '-shipped-on', null,
      left(label || '【' || primary_item.lot_seq || '・' || member_item.lot_seq || '】まとめて取引の組に登録しましたが、発送日が違います（'
        || to_char(primary_item.shipped_on, 'MM/DD') || '・' || to_char(member_item.shipped_on, 'MM/DD') || '）。どちらが正しいか確認してください', 250));
  end if;
  return 'registered';
end
$function$;

revoke all on function app.extension_register_delivery_bundle(text, text, text[]) from public, anon;
grant execute on function app.extension_register_delivery_bundle(text, text, text[]) to authenticated;
