-- 2026-12-21（2459、自己発送2）：納品担当者が「出品」で作業完了日（12/19）を送り、Amazonでも確認が取れていたのに、
-- 夜のAmazon在庫取り込み（apply_seller_inventory_report）が先に「出品中」へ切り替えたため、作業完了日が在庫に入らず請求書に載らなかった。
-- 在庫取り込みは日付を作らない決まり（app.seller_inventory_observation='on' のときは何もしない）なので、
-- そのときでも、担当者が出品で送った作業完了日（受付・確認済みの出品依頼）があればそれを使う。依頼が無ければ従来どおり入れない。
-- また、在庫取り込みが先に「出品中」にして、出品依頼の受付・確認が後になった場合も、その時点で作業完了日を入れる（FBAと同じ扱いに自己発送を足す）。

create or replace function app.listing_submission_work_date(p_item app.items)
returns date
language sql
stable
security definer
set search_path to 'pg_catalog', 'app'
as $$
  select s.work_completed_on
    from app.amazon_listing_submissions s
   where s.item_id = p_item.id
     and s.sales_channel = p_item.sales_channel
     and s.state in ('accepted', 'verified')
     and s.work_completed_on is not null
     and (s.sku = p_item.sku or exists (
       select 1 from app.item_sku_aliases a where a.item_id = p_item.id and a.sku = s.sku
     ))
     and s.work_completed_on between p_item.purchased_at and (s.created_at at time zone 'Asia/Tokyo')::date
   order by s.created_at desc
   limit 1;
$$;
revoke all on function app.listing_submission_work_date(app.items) from public, anon, authenticated;

create or replace function app.record_work_completion_date()
returns trigger
language plpgsql
set search_path to 'pg_catalog', 'app'
as $function$declare chosen date;begin
 if new.packed_on is not null or old.packed_on is not null then return new;end if;
 if current_setting('app.seller_inventory_observation',true) = 'on' then
  -- 在庫取り込みでは日付を作らない。担当者が出品で送った作業完了日があるときだけ、それを入れる（2026-12-21 2459）。
  if app.sales_channel_family(new.sales_channel) in ('FBA','自己発送') and new.product_registered_at is not null
     and old.product_registered_at is null and new.status in ('出品中','取引中','販売済') then
   chosen:=app.listing_submission_work_date(new);
   if chosen is not null then
    new.packed_on:=chosen;
    new.packed_completed_at:=coalesce(new.packed_completed_at,clock_timestamp());
   end if;
  end if;
  return new;
 end if;
 if (app.sales_channel_family(new.sales_channel) in ('FBA','自己発送') and new.product_registered_at is not null and old.product_registered_at is null and new.status in ('出品中','取引中','販売済'))
 or (old.status<>'返品処理' and new.status='返品処理' and new.returned_on is not null) then
  chosen:=nullif(current_setting('app.work_completed_on',true),'')::date;
  new.packed_on:=coalesce(chosen,(clock_timestamp() at time zone 'Asia/Tokyo')::date);
  new.packed_completed_at:=coalesce(new.packed_completed_at,clock_timestamp());
 end if;
 return new;
end $function$;

-- 出品依頼の受付・確認のときの記録。FBAは従来どおり商品登録前から入れる。
-- 自己発送は「出品」の完了処理（complete_verified_amazon_listing）で入るので、すでに出品中・取引中・販売済になっているときだけ入れる。
create or replace function app.record_fba_listing_inventory_work_date()
returns trigger
language plpgsql
security definer
set search_path to 'pg_catalog', 'app'
as $function$
begin
  update app.items i
     set packed_on=new.work_completed_on
   where i.id=new.item_id
     and i.packed_on is null
     and i.sales_channel=new.sales_channel
     and (i.status in ('出品中','取引中','販売済')
       or (app.sales_channel_family(i.sales_channel)='FBA' and i.status='商品登録前'))
     and (i.sku=new.sku or exists (
       select 1 from app.item_sku_aliases a where a.item_id=i.id and a.sku=new.sku
     ))
     and new.work_completed_on between i.purchased_at and (new.created_at at time zone 'Asia/Tokyo')::date;
  return new;
end;
$function$;

drop trigger if exists amazon_listing_record_fba_work_date on app.amazon_listing_submissions;
create trigger amazon_listing_record_fba_work_date
  after insert or update of state on app.amazon_listing_submissions
  for each row
  when (new.sales_channel = any (array['FBA','FBA1','FBA2','自己発送','自己発送1','自己発送2']::app.sales_channel[])
        and new.state = any (array['accepted','verified']))
  execute function app.record_fba_listing_inventory_work_date();
