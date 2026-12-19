-- 2026-12-19 登録したばかりの商品は、点検の「済んでいない商品」に数えない。止まっているときは今までどおり知らせる。
begin;
do $$
declare elig text := '["weekly-eligibility-health"%'; cat text := '["category-health", "amazon"%';
begin
  delete from app.sale_notices where source_key like elig or source_key like cat;
  update app.products set amazon_eligibility_checked_at = now(), amazon_category_checked_at = now();
  insert into app.products(asin, model_no, maker, list_price, payout_estimate, shipping_category) values ('BZZHEALTH1', 'HEALTH-1', 'SONY', 6000, 4800, '小');
  if app.check_weekly_eligibility_health() <> 0 then raise exception 'new product reported as unchecked'; end if;
  perform app.check_category_health();
  if exists (select 1 from app.sale_notices where source_key like cat) then raise exception 'new product reported as unread category'; end if;
  -- 登録から日がたっても一度も確かめていない商品は知らせる
  insert into app.products(asin, model_no, maker, list_price, payout_estimate, shipping_category, created_at, updated_at)
    values ('BZZHEALTH2', 'HEALTH-2', 'SONY', 6000, 4800, '小', now() - interval '3 days', now() - interval '3 days');
  if app.check_weekly_eligibility_health() <> 1 then raise exception 'never checked product not reported'; end if;
  perform app.check_category_health();
  if not exists (select 1 from app.sale_notices where source_key like cat) then raise exception 'never read category not reported'; end if;
  -- 前の確認から9日・10日より前の商品も、今までどおり知らせる
  delete from app.sale_notices where source_key like elig or source_key like cat;
  update app.products set amazon_eligibility_checked_at = now() - interval '8 days', amazon_category_checked_at = now() - interval '9 days' where asin in ('BZZHEALTH1', 'BZZHEALTH2');
  if app.check_weekly_eligibility_health() <> 0 then raise exception 'reported too early'; end if;
  update app.products set amazon_eligibility_checked_at = now() - interval '9 days 1 hour', amazon_category_checked_at = now() - interval '10 days 1 hour' where asin = 'BZZHEALTH1';
  if app.check_weekly_eligibility_health() <> 1 then raise exception 'stopped weekly check not reported'; end if;
  perform app.check_category_health();
  if not exists (select 1 from app.sale_notices where source_key like cat) then raise exception 'stopped category refresh not reported'; end if;
end $$;
rollback;
