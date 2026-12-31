-- 2026-12-31 ユーザー指示：Amazonの自己発送は、お客様へ直接送る送料が引かれていないので、
--   全商品で引いている500円とは別に、送料としてさらに500円（仮）を引いて、振込想定金額と利益を出す。
--   売れた通知・取引中の利益・日別売上・出品中の振込想定金額が対象。FBA・メルカリ・ヤフオクは変えない。
--   確定後の利益で引かれる items.shipping_cost には入れない（トランザクション確定後は今までどおり実際の振込額）。

-- 自己発送の送料（仮）。変える時はここだけ直す。
create or replace function app.amazon_self_ship_postage()
returns bigint language sql immutable set search_path to '' as $$ select 500::bigint $$;
revoke all on function app.amazon_self_ship_postage() from public, anon, authenticated;

create or replace function app.amazon_net_payout(p_payout bigint, p_self_ship boolean)
returns bigint language sql immutable set search_path to '' as $$
  select case when p_self_ship and p_payout is not null then greatest(p_payout - app.amazon_self_ship_postage(), 0) else p_payout end;
$$;
revoke all on function app.amazon_net_payout(bigint, boolean) from public, anon, authenticated;

create or replace function app.amazon_payout_check_valid(c app.amazon_payout_checks)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (
    select 1 from app.items i
     where i.id = c.item_id and i.sold_on is null and i.asin is not null
       and app.sales_channel_family(i.sales_channel) in ('FBA', '自己発送')
       and case c.reason
         when 'sale' then i.status = '取引中'
           and exists (select 1 from app.sale_notices n where n.id = c.notice_id and n.cancelled_at is null)
         when 'price_change' then i.status = '出品中'
           and not exists (select 1 from app.amazon_payout_checks later
             where later.item_id = c.item_id and later.reason = 'price_change' and later.requested_at > c.requested_at)
         -- 見直しは振込想定金額だけ。待っている間に販売想定価格が変わっていれば使わない（古い値段へ戻さないため）。
         else i.status not in ('販売済', '返品処理') and i.planned_price = c.price
       end);
$$;

create or replace function app.finish_amazon_payout_check(p_id uuid, p_payout bigint, p_error text default null)
returns boolean language plpgsql security definer set search_path to '' as $$
declare c app.amazon_payout_checks; item app.items; net bigint;
begin
  select w.* into c from app.amazon_payout_checks w where w.id = p_id and w.done_at is null for update;
  if c.id is null then return false; end if;
  if p_payout is null or p_payout < 0 or p_payout > c.price then
    update app.amazon_payout_checks w
       set last_error = left(coalesce(p_error, '手数料の見積もりを確認できませんでした'), 300),
           done_at = case when w.attempts >= 8 then clock_timestamp() end,
           result = case when w.attempts >= 8 then 'failed' end
     where w.id = c.id;
    return false;
  end if;
  select i.* into item from app.items i where i.id = c.item_id for update;
  if not app.amazon_payout_check_valid(c) then
    update app.amazon_payout_checks w set done_at = clock_timestamp(), result = 'skipped' where w.id = c.id;
    return false;
  end if;
  net := app.amazon_net_payout(p_payout, app.sales_channel_family(item.sales_channel) = '自己発送');
  -- ここでの書き込みを合図に、もう一度見直しの待ちを作らない。
  perform set_config('app.amazon_payout_writing', '1', true);
  update app.items i set planned_price = c.price, planned_payout = net
   where i.id = c.item_id and (i.planned_price is distinct from c.price or i.planned_payout is distinct from net);
  perform set_config('app.amazon_payout_writing', '', true);
  if c.notice_id is not null then
    update app.sale_notices n set payout_estimate = net where n.id = c.notice_id;
  end if;
  update app.amazon_payout_checks w
     set done_at = clock_timestamp(), result = 'applied', last_error = null,
         old_price = item.planned_price, old_payout = item.planned_payout, new_payout = net
   where w.id = c.id;
  return true;
end $$;

create or replace function app.record_amazon_sale_page(p_account text, p_lease uuid, p_rows jsonb)
 returns integer
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  activation timestamptz;
  item app.items;
  r record;
  channel text;
  label text;
  queued integer:=0;
  item_price text;
  key text;
  check_id uuid;
begin
  select enabled_at into strict activation from app.amazon_sale_poll
  where account_id=p_account and lease_id=p_lease and lease_until>now() for update;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows)>200 then
    raise exception 'Invalid orders page';
  end if;
  -- payout：売れた値段−Amazonの手数料−500円（Edge関数が付ける。取れなかった時は空）。自己発送の送料は app.amazon_net_payout で引く
  for r in select * from jsonb_to_recordset(p_rows) as x(order_id text,line_id text,sku text,asin text,product_title text,
     fulfillment text,purchased_at timestamptz,amount integer,payout bigint) loop
    if r.purchased_at is null or r.purchased_at < activation or r.purchased_at > now()
      or coalesce(r.order_id,'') !~ '^[0-9]{3}-[0-9]{7}-[0-9]{7}$' or length(coalesce(r.line_id,'')) not between 1 and 80
      or length(coalesce(r.sku,'')) not between 1 and 160 or coalesce(r.asin,'') !~ '^[A-Z0-9]{10}$'
      or coalesce(r.fulfillment,'') not in ('AMAZON','MERCHANT') then continue;end if;
    channel := (case r.fulfillment when 'AMAZON' then 'FBA' else '自己発送' end);
    label := (case p_account when 'amazon-1' then 'Amazon1' else 'Amazon2' end)||'（'||channel||'）';
    select i.* into item from app.items i
    where i.id=(select min(m.id::text)::uuid from app.items m where btrim(m.asin::text)=r.asin
      and (m.sales_channel::text=channel||right(p_account,1) or (p_account='amazon-1' and m.sales_channel::text=channel))
      and app.inventory_sku_matches(m.id,m.sku,r.sku) having count(*)=1);
    if item.id is not null then
      update app.items i set status='取引中',
        seller_trade_key=case when r.fulfillment='MERCHANT' then null else i.seller_trade_key end,
        seller_cancelled_at=case when r.fulfillment='MERCHANT' then null else i.seller_cancelled_at end,
        seller_cancelled_trade_key=case when r.fulfillment='MERCHANT' then null else i.seller_cancelled_trade_key end
      where i.id=item.id
        and (i.status='出品中'
          or (r.fulfillment='AMAZON' and i.status='商品登録前' and exists(
            select 1 from app.fba_inbound_items fi join app.fba_inbound_plans p on p.id=fi.plan_id
            where fi.item_id=i.id and p.stage<>'cancelled')))
        and i.sold_on is null and i.returned_on is null
        and not coalesce(i.malfunction_reported and i.malfunction_resolved_at is null,false)
        and (not i.is_accessory or app.is_standalone_accessory_serial(i.sku,i.lot_seq))
        and ((r.fulfillment='AMAZON' and i.sales_channel::text in ('FBA','FBA1','FBA2'))
          or (r.fulfillment='MERCHANT' and i.sales_channel::text in ('自己発送','自己発送1','自己発送2')))
        and r.purchased_at >= coalesce(
          case when r.fulfillment='AMAZON' then least(i.product_registered_at,
            (select min(p.created_at) from app.fba_inbound_items fi join app.fba_inbound_plans p on p.id=fi.plan_id
             where fi.item_id=i.id and p.stage<>'cancelled')) else i.product_registered_at end,
          i.purchased_at::timestamp at time zone 'Asia/Tokyo')
        and (i.purchased_at is null or (r.purchased_at at time zone 'Asia/Tokyo')::date >= i.purchased_at);
    end if;
    item_price := case when r.amount>0 then '｜'||to_char(r.amount,'FM999,999,990')||'円' end;
    key := jsonb_build_array(p_account,r.order_id,r.line_id)::text;
    if app.record_amazon_sale_notice(key,item.id,
      concat(label,'で売れました｜【',coalesce(app.product_serial(item.sku,item.lot_seq),left(r.sku,45)),'】',
        left(coalesce(item.title,r.product_title,''),100),item_price),
      case when r.amount>0 then r.amount::bigint end,app.amazon_net_payout(r.payout,r.fulfillment='MERCHANT')) then
      queued:=queued+1;
      -- 取引中の振込想定金額も、売れた値段の手数料で入れ直す。取れていなければ待ちに残り、後で取り直す。
      -- ここで失敗しても、売れた通知と取引中への変更は止めない。
      begin
        insert into app.amazon_payout_checks(item_id,notice_id,reason,price)
          select i.id,n.id,'sale',r.amount from app.items i join app.sale_notices n on n.source_key=key
          where i.id=item.id and i.status='取引中' and r.amount>0
          returning id into check_id;
        if check_id is not null and r.payout is not null then
          perform app.finish_amazon_payout_check(check_id,r.payout);
        end if;
      exception when others then
        raise warning 'record_amazon_sale_page payout: %',sqlerrm;
      end;
    end if;
  end loop;
  return queued;
end $function$;

-- 自己発送とFBAを切り替えた時は、手数料と送料の両方が変わるので取り直す（FBAに切り替えた後に500円が残らない）。
-- 自己発送の商品は、販売想定価格を手で変えた時・出品中になった時も取り直す（商品リストの金額には送料が入っていないため）。
create or replace function app.queue_amazon_payout_after_self_ship_change()
returns trigger language plpgsql security definer set search_path to '' as $$
declare was text := app.sales_channel_family(old.sales_channel)::text; is_now text := app.sales_channel_family(new.sales_channel)::text;
begin
  if coalesce(current_setting('app.amazon_payout_writing', true), '') = '1' then return null; end if;
  if new.sold_on is not null or new.status in ('販売済', '返品処理') or new.asin is null or coalesce(new.planned_price, 0) <= 0
    or (new.is_accessory and not app.is_standalone_accessory_serial(new.sku, new.lot_seq)) then return null; end if;
  if (is_now = '自己発送' and (was is distinct from is_now or new.planned_price is distinct from old.planned_price
        or (new.status = '出品中' and old.status is distinct from new.status)))
    or (is_now = 'FBA' and was = '自己発送') then
    begin
      insert into app.amazon_payout_checks(item_id, reason, price) values (new.id, 'recheck', new.planned_price);
    exception when others then
      raise warning 'queue_amazon_payout_after_self_ship_change: %', sqlerrm;
    end;
  end if;
  return null;
end $$;
revoke all on function app.queue_amazon_payout_after_self_ship_change() from public, anon, authenticated;
create trigger items_zz_queue_self_ship_payout after update of sales_channel, planned_price, status on app.items
  for each row execute function app.queue_amazon_payout_after_self_ship_change();
