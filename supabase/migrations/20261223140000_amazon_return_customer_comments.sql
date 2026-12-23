-- 2026-12-23 ユーザー指示：Amazonの返品理由（品質がよくない など）の下に書かれている、購入者の詳しい返品理由も取り込む。
-- 返品レポートの customer-comments を保存し、返品の在庫の「返品理由」に日本語の理由と一緒に出す。

alter table app.amazon_fba_customer_returns add column if not exists customer_comments text
  check (customer_comments is null or length(customer_comments) <= 1000);

-- 在庫の「返品理由」に出す文。Amazonの理由コードを日本語にし、購入者のコメントがあれば後ろに付ける。
create or replace function app.amazon_return_reason_text(p_reason text, p_comments text)
 returns text
 language sql
 immutable
 set search_path to ''
as $function$
  select nullif(concat_ws('｜',
    case upper(btrim(coalesce(p_reason, '')))
      when '' then null
      when 'DEFECTIVE' then '不良品（DEFECTIVE）'
      when 'QUALITY_UNACCEPTABLE' then '品質がよくない（QUALITY_UNACCEPTABLE）'
      when 'NOT_AS_DESCRIBED' then '説明と違う（NOT_AS_DESCRIBED）'
      when 'DAMAGED_BY_CARRIER' then '配送中の破損（DAMAGED_BY_CARRIER）'
      when 'DAMAGED_BY_FC' then 'Amazon倉庫での破損（DAMAGED_BY_FC）'
      when 'UNWANTED_ITEM' then '不要になった（UNWANTED_ITEM）'
      when 'ORDERED_WRONG_ITEM' then '間違えて注文（ORDERED_WRONG_ITEM）'
      when 'MISSING_PARTS' then '部品・付属品が足りない（MISSING_PARTS）'
      when 'SWITCHEROO' then '別の物が返ってきた（SWITCHEROO）'
      when 'NO_REASON_GIVEN' then '理由なし（NO_REASON_GIVEN）'
      else btrim(p_reason) end,
    case when nullif(btrim(coalesce(p_comments, '')), '') is not null then '購入者のコメント：' || btrim(p_comments) end), '');
$function$;

-- 在庫の今の返品理由に、取り込んだ理由・コメントを合わせる。
-- 取り込んだままの文（空・理由コードそのもの・前回の自動の文）なら新しい自動の文に置き換え、
-- 人が書いた理由なら消さずに、まだ無いときだけ後ろに購入者のコメントを付け足す。
create or replace function app.amazon_return_reason_merge(p_current text, p_reason text, p_comments text, p_prev_reason text, p_prev_comments text)
 returns text
 language sql
 immutable
 set search_path to ''
as $function$
  select case
    when nullif(btrim(coalesce(p_current, '')), '') is null
      or p_current in (btrim(coalesce(p_reason, '')), btrim(coalesce(p_prev_reason, '')))
      or p_current = app.amazon_return_reason_text(p_prev_reason, p_prev_comments)
      or p_current = app.amazon_return_reason_text(p_reason, null)
      then coalesce(app.amazon_return_reason_text(p_reason, p_comments), nullif(btrim(coalesce(p_current, '')), ''))
    when nullif(btrim(coalesce(p_comments, '')), '') is not null and strpos(p_current, btrim(p_comments)) = 0
      then p_current || '｜購入者のコメント：' || btrim(p_comments)
    else p_current end;
$function$;

create or replace function app.import_amazon_fba_customer_returns(p_account_id text, p_lease_id uuid, p_report_id text, p_rows jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  job app.amazon_fba_return_sync;
  shipment record;
  source_item app.items;
  saved app.amazon_fba_customer_returns;
  existing_id uuid;
  manual_count integer;
  imported integer:=0;
  linked integer:=0;
  review integer:=0;
  review_note text;
  source_channel text;
  return_deliverer uuid;
  deliverer_code text;
  comments text;
begin
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows)>100 then
    raise exception 'Amazon返品明細の形式が不正です' using errcode='22023';
  end if;
  select * into job from app.amazon_fba_return_sync where account_id=p_account_id
    and lease_id=p_lease_id and report_id=p_report_id and lease_until>clock_timestamp() for update;
  if not found then raise exception 'Amazon返品レポートの処理が更新されました'; end if;

  for shipment in select * from jsonb_to_recordset(p_rows) as r(
    amazon_order_id text, source_sku text, returned_on date, quantity int,
    reason text, disposition text, amazon_status text, lpn text, customer_comments text, conflict boolean
  ) order by source_sku,amazon_order_id loop
    if shipment.returned_on<job.import_from then continue; end if;
    if coalesce(shipment.amazon_order_id,'') !~ '^[0-9]{3}-[0-9]{7}-[0-9]{7}$'
      or coalesce(length(btrim(shipment.source_sku)),0) not between 1 and 128
      or shipment.returned_on is null or shipment.returned_on>(now() at time zone 'Asia/Tokyo')::date
      or shipment.quantity is null or shipment.quantity<1
      or length(shipment.reason)>200 or length(shipment.disposition)>100
      or length(shipment.amazon_status)>100 or length(shipment.lpn)>100
      or length(shipment.customer_comments)>1000 then
      raise exception 'Amazon返品明細の識別情報を確認できません' using errcode='22023';
    end if;
    comments:=nullif(btrim(coalesce(shipment.customer_comments,'')),'');
    select * into saved from app.amazon_fba_customer_returns
    where account_id=p_account_id and amazon_order_id=shipment.amazon_order_id and source_sku=shipment.source_sku;
    if saved.registered_at is not null then
      -- 登録済みの返品にも、あとから購入者のコメントを入れる（人が書いた理由は消さずに付け足す）。
      if comments is not null and saved.customer_comments is distinct from comments then
        update app.amazon_fba_customer_returns set customer_comments=comments, updated_at=now()
        where account_id=saved.account_id and amazon_order_id=saved.amazon_order_id and source_sku=saved.source_sku;
        update app.items i set return_reason=app.amazon_return_reason_merge(i.return_reason,shipment.reason,comments,saved.reason,saved.customer_comments)
        where i.id=saved.item_id
          and i.return_reason is distinct from app.amazon_return_reason_merge(i.return_reason,shipment.reason,comments,saved.reason,saved.customer_comments);
      end if;
      continue;
    end if;

    select i.* into source_item from app.items i
    where not i.is_accessory and i.sku~'^[0-9]+[a-z]*[-_].+$'
      and (i.sku=shipment.source_sku or i.id=(select a.item_id from app.item_sku_aliases a where a.sku=shipment.source_sku))
    order by (i.sku=shipment.source_sku) desc limit 1;
    source_channel:=case p_account_id when 'amazon-1' then 'FBA1' else 'FBA2' end;
    review_note:=case
      when shipment.conflict then '同じ注文・SKUの返品明細が複数あります'
      when shipment.quantity<>1 then 'SKUの返品数量が1点ではありません'
      when source_item.id is null then '元商品をSKUで照合できません'
      when not coalesce(source_item.sales_channel::text=source_channel
        or (p_account_id='amazon-1' and source_item.sales_channel::text='FBA'),false)
        then '元商品のAmazonアカウントを照合できません'
      when source_item.purchaser_id is null or nullif(btrim(source_item.title),'') is null
        then '元商品の担当者または商品名が未登録です'
      else null end;
    existing_id:=null;
    if review_note is null then
      -- This is the same per-lot lock used by the existing a/aa SKU trigger.
      perform pg_advisory_xact_lock(hashtextextended('amazon-return:' || source_item.lot_seq::text || ':' ||
        (regexp_match(source_item.sku,'^([0-9]+)'))[1],179049));
      select i.* into source_item from app.items i where i.id=source_item.id and not i.is_accessory
        and (i.sku=shipment.source_sku or exists(select 1 from app.item_sku_aliases a where a.sku=shipment.source_sku and a.item_id=i.id))
        and (i.sales_channel::text=source_channel or (p_account_id='amazon-1' and i.sales_channel::text='FBA')) for update;
      if not found then review_note:='元商品の販売先が変わったため確認が必要です'; end if;
    end if;
    if review_note is null then
      select case coalesce(p.shipping_category::text,case
        when source_item.description_template='ブルーレイレコーダー' then 'ブ'
        when source_item.description_template='小物' then '小'
        when source_item.description_template is null and source_item.work_stream='ブルーレイ' then 'ブ'
        when source_item.description_template is null and source_item.work_stream::text in ('その他','付属品','小型','標準','大型','特大型') then '小'
      end) when 'ブ' then 'II' when '小' then 'DD' end into deliverer_code
      from (values (1)) seed(n)
      left join app.products p on p.id=source_item.product_id
        or (source_item.product_id is null and (nullif(source_item.asin,'')=p.asin AND ((NOT (EXISTS ( SELECT 1 FROM app.products dup WHERE ((dup.asin = p.asin) AND (dup.id <> p.id))))) OR (p.id = app.catalog_product_for_item(source_item.id, (source_item.asin)::text)))));
      return_deliverer:=source_item.deliverer_id;
      if deliverer_code is not null then
        select s.id into return_deliverer from app.staff s where s.code=deliverer_code and s.is_active;
      end if;
      if return_deliverer is null then review_note:='返品の納品担当者を確認できません'; end if;
    end if;
    if review_note is null then
      select count(*),(array_agg(i.id))[1] into manual_count,existing_id from app.items i
      where i.lot_seq=source_item.lot_seq and i.id<>source_item.id and not i.is_accessory
        and i.marketplace='Amazon返品' and coalesce(i.amazon_returned_on,i.purchased_at)=shipment.returned_on
        and (i.sales_channel::text=source_channel or (p_account_id='amazon-1' and i.sales_channel::text='FBA'))
        and not exists(select 1 from app.amazon_fba_customer_returns x where x.item_id=i.id);

      if manual_count>1 then
        review_note:='同じ返品日の手入力済みの返品が複数あります';
      elsif manual_count=1 then
        update app.items i set return_reason=app.amazon_return_reason_merge(i.return_reason,shipment.reason,comments,null,null)
        where i.id=existing_id
          and i.return_reason is distinct from app.amazon_return_reason_merge(i.return_reason,shipment.reason,comments,null,null);
        linked:=linked+1;
      elsif exists(
        select 1 from app.items i
        where i.lot_seq=source_item.lot_seq and i.id<>source_item.id and not i.is_accessory
          and i.marketplace='Amazon返品' and i.amazon_returned_on is null
          and (i.created_at at time zone 'Asia/Tokyo')::date between shipment.returned_on-30 and shipment.returned_on+30
          and not exists(select 1 from app.amazon_fba_customer_returns x where x.item_id=i.id)
      ) then
        review_note:='同じ通番号に返品日未入力の返品登録があります';
      else
        begin
          insert into app.items(lot_seq,purchaser_id,deliverer_id,work_stream,title,cost_amount,
            marketplace,marketplace_item_id,marketplace_url,product_id,asin,condition,
            planned_price,planned_payout,sales_channel,purchased_at,return_reason)
          values(source_item.lot_seq,source_item.purchaser_id,return_deliverer,source_item.work_stream,
            source_item.title,0,'Amazon返品',source_item.marketplace_item_id,source_item.marketplace_url,
            source_item.product_id,source_item.asin,source_item.condition,
            source_item.planned_price,source_item.planned_payout,source_item.sales_channel,shipment.returned_on,
            app.amazon_return_reason_text(shipment.reason,comments))
          returning id into existing_id;
          imported:=imported+1;
          insert into app.amazon_fba_removal_requests(item_id,account_id,source_sku,merchant_order_id)
          values(existing_id,p_account_id,shipment.source_sku,'R'||upper(substr(replace(existing_id::text,'-',''),1,9)))
          on conflict (item_id) do nothing;
        exception when unique_violation then
          review_note:='返品用のSKUが既存の在庫と重複しました';
        end;
      end if;
    end if;
    if review_note is not null then review:=review+1; existing_id:=null; end if;
    insert into app.amazon_fba_customer_returns(account_id,amazon_order_id,source_sku,returned_on,quantity,
      reason,disposition,amazon_status,lpn,customer_comments,item_id,source_item_id,review_reason,registered_at)
    values (p_account_id,shipment.amazon_order_id,shipment.source_sku,shipment.returned_on,shipment.quantity,
      shipment.reason,shipment.disposition,shipment.amazon_status,shipment.lpn,comments,existing_id,source_item.id,review_note,
      case when existing_id is not null then now() end)
    on conflict(account_id,amazon_order_id,source_sku) do update
    set returned_on=excluded.returned_on,quantity=excluded.quantity,reason=excluded.reason,
      disposition=excluded.disposition,amazon_status=excluded.amazon_status,lpn=excluded.lpn,
      -- 後のレポートでコメントが空でも、前に取り込んだコメントは消さない。
      customer_comments=coalesce(excluded.customer_comments,app.amazon_fba_customer_returns.customer_comments),
      item_id=excluded.item_id,source_item_id=excluded.source_item_id,review_reason=excluded.review_reason,
      registered_at=excluded.registered_at,updated_at=now();
  end loop;
  return jsonb_build_object('imported',imported,'linked',linked,'review',review);
end;
$function$;

-- 今ある返品の在庫の理由コードも日本語にする（取り込んだままのもの＝理由コードと同じ文字のときだけ）。
update app.items i set return_reason=app.amazon_return_reason_text(r.reason,r.customer_comments)
  from app.amazon_fba_customer_returns r
 where r.item_id=i.id and i.return_reason=r.reason and nullif(btrim(r.reason),'') is not null;

revoke all on function app.amazon_return_reason_text(text, text) from public, anon, authenticated;
revoke all on function app.amazon_return_reason_merge(text, text, text, text, text) from public, anon, authenticated;
