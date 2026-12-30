-- 2026-12-30 ユーザー指示：メルカリの配達済み・「受取」済みの自動の受取評価が動いていなかったのを直す。
-- 原因：app.mercari_arrival_candidate が「評価の記録が1件でもあれば対象外」としていたため、
-- 拡張機能が評価の予約（reserved）を入れた直後の確認で、自分の予約のせいで対象外になり、予約を取り消していた。
-- 直し：予約中（reserved）と送信中（submitting）の記録は、対象から外す理由にしない。
-- 二重の送信は、marketplace_extension_receipt の reserve が既存の記録を見て断るので、今までどおり起きない。
-- 評価済み（succeeded）と結果不明（unknown）は今までどおり対象外。動作不良・破損・返品などの条件も変えない。
create or replace function app.mercari_arrival_candidate(p_item app.items)
returns boolean language sql stable security definer set search_path to '' as $function$
  select (p_item).marketplace = 'メルカリ'
    and coalesce((p_item).marketplace_item_id, '') ~ '^m[0-9]{6,20}$'
    and (p_item).inspected_at is null
    and (p_item).status::text in ('受取前', '検品中')
    and not coalesce((p_item).malfunction_reported, false)
    and (p_item).malfunction_reported_at is null
    and not coalesce((p_item).has_physical_damage, false)
    and (p_item).returned_on is null
    and (p_item).return_request_completed_at is null
    and (p_item).purchased_at >= current_date - 60
    and not app.receipt_item_is_spare_accessory(p_item)
    and not exists(select 1 from app.marketplace_extension_receipts r
      where r.marketplace = 'メルカリ' and r.marketplace_item_id = (p_item).marketplace_item_id
        and r.state not in ('reserved', 'submitting'))
    and not exists(select 1 from app.receipt_evaluation_tasks done join app.items d on d.id = done.item_id
      where done.completed_at is not null and d.marketplace = 'メルカリ'
        and d.marketplace_item_id = (p_item).marketplace_item_id);
$function$;
revoke all on function app.mercari_arrival_candidate(app.items) from public, anon;
grant execute on function app.mercari_arrival_candidate(app.items) to authenticated;

notify pgrst, 'reload schema';
