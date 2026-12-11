-- 2026-12-11 再発防止：出品後の確認ができず「不明」になった出品を、時間をおいて自動で読み取り確認し直す。
-- 依頼するのは読み取りだけの確認（拡張機能が出品一覧で同じ商品を探す）。出品の再送はしない（不明の出品は順番待ちに戻さない）。
-- 1件につき自動は3回まで。前回の確認が終わって（または止まって）30分たったものだけ。2日より古いものは対象外。
create or replace function app.auto_request_uncertain_listing_checks() returns integer
language plpgsql security definer set search_path=pg_catalog,app as $$
declare n integer;
begin
 update app.seller_operations o
 set result=(o.result-'last_check_note')||jsonb_build_object(
   'read_check_url',o.result->'read_check_url',
   'read_check_request',gen_random_uuid()::text,'read_check_state','queued','read_check_requested_at',clock_timestamp(),
   'auto_read_checks',coalesce((o.result->>'auto_read_checks')::int,0)+1)
 where o.kind='listing' and o.status='uncertain'
   and o.finished_at<clock_timestamp()-interval '5 minutes' and o.created_at>clock_timestamp()-interval '2 days'
   and coalesce((o.result->>'auto_read_checks')::int,0)<3
   and (o.result->>'read_check_state' is null
     or (o.result->>'read_check_state'='done' and coalesce((o.result->>'read_check_finished_at')::timestamptz,(o.result->>'read_check_requested_at')::timestamptz)<clock_timestamp()-interval '30 minutes')
     or (o.result->>'read_check_state'='running' and (o.result->>'read_check_requested_at')::timestamptz<clock_timestamp()-interval '30 minutes'))
   and exists(select 1 from app.items i where i.id=o.item_id and i.status=o.expected_status and i.updated_at=o.expected_updated_at and i.sales_channel=o.channel and i.sold_on is null);
 get diagnostics n=row_count;
 return n;
end $$;
revoke all on function app.auto_request_uncertain_listing_checks() from public,anon,authenticated;
select cron.schedule('auto-recheck-uncertain-listing','*/10 * * * *',$cmd$ select app.auto_request_uncertain_listing_checks(); $cmd$);
