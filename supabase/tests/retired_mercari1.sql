-- 2026-12-24 メルカリ1（mercari-1）は停止。サーバー側で待たない・通知しない・連絡を作らない。
begin;
set local role authenticated;
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,tracking_no,marketplace_item_id,purchase_account_id)
select 994001,(select id from app.staff where code='AA'),(select id from app.staff where code='DD'),current_date-3,'retired mercari body',1000,'メルカリ','771100','m1400000001','mercari-1';
do $$declare v_today date := (clock_timestamp() at time zone 'Asia/Tokyo')::date; n integer;begin
 if not app.is_retired_marketplace_account('mercari-1') or app.is_retired_marketplace_account('mercari-2') or app.is_retired_marketplace_account(null) then raise exception 'Retired account list changed';end if;
 if app.extension_report_sales_check_problem('mercari-1','画面確認待ち') then raise exception 'Retired account sent a sales-check notice';end if;
 if exists(select 1 from app.sale_notices where source_key like '%sales-check-problem%mercari-1%') then raise exception 'Retired account notice was stored';end if;
 if not app.extension_report_sales_check_problem('mercari-2','画面確認待ち') then raise exception 'Active account notice stopped';end if;
 -- 販売確認の開始待ちは、メルカリ1を待たずに6アカウントで開く
 if app.extension_seller_daily_barrier(v_today,'88888888-0000-4000-8000-000000000011',array['mercari-2']) then raise exception 'Daily barrier opened early';end if;
 if not app.extension_seller_daily_barrier(v_today,'88888888-0000-4000-8000-000000000012',array['auctions-1','auctions-2','flea-1','flea-2','rakuma-1']) then raise exception 'Daily barrier waited for the retired account';end if;
 -- 受取の連絡はメルカリ1あてには作らない
 select app.queue_supplier_receipt_message(id) into n from app.items where lot_seq=994001 and not is_accessory limit 1;
 if n<>0 or exists(select 1 from app.supplier_operations where account_id='mercari-1' and external_id='m1400000001') then raise exception 'Receipt message queued for the retired account';end if;
end $$;
rollback;
