-- 2026-12-29：仕入れ先の控えの全件の読み直しは1時間に1回。間に増えた仕入れは次の読み直しで載る。変わらない行は書き直さない。
begin;
do $test$
declare got jsonb; before_xmin text; before_xmax text;
begin
 if has_table_privilege('authenticated','app.purchase_seller_scan','select') then raise exception 'scan time is readable by a browser client'; end if;
 delete from app.purchase_seller_scan;
 insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,cost_amount,purchased_at) values
  ('ヤフオク','x1300001991','https://auctions.yahoo.co.jp/jp/auction/x1300001991','fixture','1件目',1000,'2099-01-03'),
  ('メルカリ','m13000001992','https://jp.mercari.com/item/m13000001992','fixture','別のサイト',1000,'2099-01-03'),
  ('メルカリ','3KbdfVtQCDtQt9By9Sqquh','https://mercari-shops.com/orders/3KbdfVtQCDtQt9By9Sqquh','fixture','アカウント不明のShops',1000,'2099-01-03');
 perform set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111',true);
 got := app.purchase_seller_claim('auctions',15);
 if not got ? 'x1300001991' then raise exception 'first claim did not scan: %',got; end if;
 if not exists (select 1 from app.purchase_sellers where site='mercari' and marketplace_item_id='m13000001992') then raise exception 'one scan must cover every site'; end if;
 if (select count(*) from app.purchase_seller_scan)<>1 then raise exception 'scan time was not kept'; end if;

 -- 1時間たっていない：増えた仕入れはまだ載らないが、控え待ちは渡す
 insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,cost_amount,purchased_at) values
  ('ヤフオク','x1300001993','https://auctions.yahoo.co.jp/jp/auction/x1300001993','fixture','2件目',1000,'2099-01-04');
 update app.purchase_sellers set claimed_at=now()-interval '5 minutes' where site='auctions';
 got := app.purchase_seller_claim('auctions',15);
 if got ? 'x1300001993' then raise exception 'scanned again within the hour'; end if;
 if not app.purchase_seller_claim('mercari',15) ? 'm13000001992' then raise exception 'pending rows must be claimed without a scan'; end if;

 -- 1時間後：増えた仕入れが載り、後から分かったアカウントも入る。変わらない行はそのまま
 select xmin::text,xmax::text into before_xmin,before_xmax from app.purchase_sellers where marketplace_item_id='m13000001992';
 update app.marketplace_purchase_drafts set account_label='メルカリ2' where marketplace_item_id='3KbdfVtQCDtQt9By9Sqquh';
 update app.purchase_seller_scan set scanned_at=now()-interval '61 minutes';
 update app.purchase_sellers set claimed_at=now()-interval '5 minutes' where site='auctions';
 got := app.purchase_seller_claim('auctions',15);
 if not got ? 'x1300001993' then raise exception 'new purchase was not found after an hour: %',got; end if;
 if (select account_id from app.purchase_sellers where marketplace_item_id='3KbdfVtQCDtQt9By9Sqquh') is distinct from 'mercari-2' then raise exception 'late account was not filled'; end if;
 if (select xmin::text||'/'||xmax::text from app.purchase_sellers where marketplace_item_id='m13000001992') is distinct from before_xmin||'/'||before_xmax then raise exception 'an unchanged row was locked or rewritten'; end if;
end $test$;
rollback;
