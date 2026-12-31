-- 2026-12-31 ユーザー指示：追跡番号がアプリに入ってから10日たった仕入れは、受け取りや検品がまだでも自動で受取評価する。
-- 評価しても、やることリストの「動作確認」は残す（動作確認の一覧は受取評価の記録を見ないので、ここでは変えない）。
-- 対象外：動作不良・破損・返品・ヤフオクのストア・予備から付けた付属品・メルカリShops・購入から60日を過ぎた物・評価済みや結果不明の物。
-- 今までの条件（検品済み、メルカリの「受取」・配達済みなど）はそのまま。

-- 追跡番号の記録から10日たち、受取評価してよい商品か
create or replace function app.receipt_tracking_overdue(p_item app.items)
returns boolean language sql stable security definer set search_path to '' as $function$
  select coalesce(
    (p_item).marketplace in ('メルカリ','ヤフオク','ヤフフリ','PayPayフリマ','ラクマ')
    and nullif(btrim((p_item).marketplace_item_id), '') is not null
    -- メルカリShopsの評価は任意で公開されるため、今までどおり対象にしない
    and ((p_item).marketplace <> 'メルカリ' or (p_item).marketplace_item_id ~ '^m[0-9]{6,20}$')
    and (p_item).inspected_at is null
    and (p_item).status::text in ('受取前', '検品中')
    and nullif(btrim((p_item).tracking_no), '') is not null
    and (p_item).purchased_at >= current_date - 60
    and exists (select 1 from app.item_tracking_recordings t
      where t.item_id = (p_item).id and t.recorded_at <= now() - interval '10 days')
    and not app.receipt_item_is_spare_accessory(p_item)
    -- 同じ取引の商品のどれかが動作不良・破損・返品なら送らない（自分も含む）
    and not exists (select 1 from app.items s
      where (s.id = (p_item).id or (s.marketplace_item_id = (p_item).marketplace_item_id
          and app.receipt_purchase_market(s.marketplace) = app.receipt_purchase_market((p_item).marketplace)))
        and (coalesce(s.malfunction_reported, false) or s.malfunction_reported_at is not null
          or coalesce(s.has_physical_damage, false) or s.returned_on is not null
          or s.return_request_completed_at is not null or s.status::text = '返品処理'))
    -- 付属品は、本体に動作不良の報告があれば原因が分かるまで送らない（今までの判定に任せる）
    and not exists (select 1 from app.items p
      where (p_item).is_accessory and p.id = (p_item).parent_item_id and p.id <> (p_item).id
        and (coalesce(p.malfunction_reported, false) or p.malfunction_reported_at is not null))
    and not ((p_item).marketplace = 'ヤフオク' and (
      coalesce((p_item).marketplace_url, '') ~* '^https://buy\.auctions\.yahoo\.co\.jp/order/status([/?#]|$)'
      or exists (select 1 from workload_private.yahoo_auction_seller_types y
        where y.auction_id = lower((p_item).marketplace_item_id) and y.is_store is true)))
    -- 予約中・送信中は自分の予約なので外さない。評価済み・結果不明は二度送らない
    and not exists (select 1 from app.marketplace_extension_receipts r
      where r.marketplace = app.receipt_purchase_market((p_item).marketplace)
        and r.marketplace_item_id = (p_item).marketplace_item_id
        and r.state not in ('reserved', 'submitting'))
    and not app.purchase_receipt_evaluated(app.receipt_purchase_market((p_item).marketplace), (p_item).marketplace_item_id),
  false);
$function$;
revoke all on function app.receipt_tracking_overdue(app.items) from public, anon;
grant execute on function app.receipt_tracking_overdue(app.items) to authenticated;

-- メルカリ：「受取」を押した物と同じ道で、配達済みの表示を待たずに評価する
create or replace function app.mercari_received_ready(p_item app.items)
returns boolean language sql stable security definer set search_path to '' as $function$
  select ((p_item).received_at is not null or app.receipt_tracking_overdue(p_item))
    and app.mercari_arrival_candidate(p_item)
$function$;
revoke all on function app.mercari_received_ready(app.items) from public, anon;
grant execute on function app.mercari_received_ready(app.items) to authenticated, service_role;

-- 既存の本体に差分だけを当てる。置き換え先が1か所に決まらなければ止める。
create or replace function pg_temp.patch_text(p_src text, p_from text, p_to text)
returns text language plpgsql as $$
declare n int := (length(p_src) - length(replace(p_src, p_from, ''))) / length(p_from);
begin
  if n <> 1 then raise exception 'patch target count %: %', n, left(p_from, 100); end if;
  return replace(p_src, p_from, p_to);
end $$;

do $patch$
declare src text;
begin
  -- 送信直前の条件。拡張機能が受け付ける根拠の名前は決まっているため、検品済みと同じ 'own' で渡し、
  -- 本当の根拠は receipt_basis に入れる。
  src := pg_get_functiondef('app.marketplace_receipt_context(app.marketplace,text)'::regprocedure);
  src := pg_temp.patch_text(src,
    $x$when p_marketplace='メルカリ' and app.mercari_arrival_ready(i) then 'arrival'$x$,
    $x$when p_marketplace='メルカリ' and app.mercari_arrival_ready(i) then 'arrival'
      when p_marketplace<>'メルカリ' and app.receipt_tracking_overdue(i) then 'own'$x$);
  src := pg_temp.patch_text(src,
    $x$'receipt_source', readiness.source,$x$,
    $x$'receipt_source', readiness.source,
    'receipt_basis', case when app.receipt_tracking_overdue(i) then 'tracking_10_days' end,$x$);
  execute src;

  -- 同梱の待ち：10日たった物は、ほかの本体の検品を待たない
  src := pg_get_functiondef('app.receipt_bundle_is_waiting(app.items)'::regprocedure);
  src := pg_temp.patch_text(src,
    $x$  source_lots := app.receipt_bundle_lots((p_item).memo);$x$,
    $x$  if app.receipt_tracking_overdue(p_item) then
    return false;
  end if;
  source_lots := app.receipt_bundle_lots((p_item).memo);$x$);
  execute src;

  -- 拡張機能が読む一覧
  src := pg_get_viewdef('app.v_receipt_evaluation_tasks'::regclass);
  src := pg_temp.patch_text(src,
    '((i.inspected_at IS NOT NULL) OR (i.is_accessory AND (parent.inspected_at IS NOT NULL)))',
    '((i.inspected_at IS NOT NULL) OR (i.is_accessory AND (parent.inspected_at IS NOT NULL)) OR app.receipt_tracking_overdue(i.*))');
  execute 'create or replace view app.v_receipt_evaluation_tasks with (security_invoker = true) as ' || src;
end
$patch$;

-- 一覧は受取評価のやることの行から作るので、10日たった物の行を30分ごとに足す。
-- メルカリは検品前用の一覧（extension_mercari_arrival_targets）に出るので足さない。
create or replace function app.enqueue_tracking_overdue_receipts()
returns integer language plpgsql security definer set search_path to '' as $function$
declare n integer;
begin
  insert into app.receipt_evaluation_tasks(item_id, requested_at)
  select i.id, now() from app.items i
   where i.marketplace in ('ヤフオク','ヤフフリ','PayPayフリマ','ラクマ')
     and i.inspected_at is null and i.status in ('受取前', '検品中')
     and i.purchased_at >= current_date - 60
     and app.receipt_tracking_overdue(i)
  on conflict (item_id) do nothing;
  get diagnostics n = row_count;
  return n;
end $function$;
revoke all on function app.enqueue_tracking_overdue_receipts() from public, anon, authenticated;

select cron.schedule('receipt-after-tracking-10-days', '25,55 * * * *', 'select app.enqueue_tracking_overdue_receipts();');

notify pgrst, 'reload schema';
