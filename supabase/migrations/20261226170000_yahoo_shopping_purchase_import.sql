-- 2026-12-26 ユーザー指示「Second StreetのYahoo!店…メールで反映してほしい」「メール＋注文履歴で作って、この1件も入れて」
-- Yahoo!ショッピングの購入を仕入れリストに入れる。
-- 拡張機能が Gmail の注文メール（本文に shopping.yahoo.co.jp を含むもの）から注文番号（<ストアID>-<数字>）を拾い、
-- Yahoo!ショッピングの注文履歴の詳細で、商品名・金額・注文日・お届け先・追跡番号・商品ページを読んで、ここに渡す。
-- 仕入先は在庫と同じ「Yahoo！ショッピング」、商品IDは注文番号、URLはストアの商品ページ（今までの在庫と同じ形）。
-- お届け先の住所・氏名は納品担当者の照合に使うだけで保存しない。

create or replace function app.yahoo_shopping_purchase_context()
returns jsonb language plpgsql stable set search_path to '' as $$
declare v_day date := (now() at time zone 'Asia/Tokyo')::date; v_ids jsonb;
begin
  if not app.is_admin() then raise exception '管理者権限が必要です'; end if;
  -- 在庫にあるもの、仕入れリストで反映・削除済みのもの、空欄（金額・納品担当者・追跡番号）がないものは読み直さない。
  select coalesce(jsonb_agg(distinct id),'[]'::jsonb) into v_ids from (
    select i.marketplace_item_id as id from app.items i
      where i.marketplace='Yahoo！ショッピング' and i.marketplace_item_id is not null
    union select d.marketplace_item_id from app.marketplace_purchase_drafts d
      where d.marketplace='Yahoo！ショッピング'
        and not (d.state='draft' and (d.cost_amount is null or d.deliverer_id is null or nullif(btrim(d.tracking_no),'') is null))
  ) known;
  return jsonb_build_object('day',v_day,'cutoff',(v_day-14),'knownIds',v_ids);
end $$;

create or replace function app.yahoo_shopping_purchase_import(p_account_label text, p_order jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_day date := (now() at time zone 'Asia/Tokyo')::date;
  v_id text; v_title text; v_url text; v_date date; v_price bigint; v_tracking text; v_deliverer uuid;
  v_product_id uuid; v_model_no text; v_product_no integer; v_asin char(10); v_planned_price bigint; v_planned_payout bigint;
  was_inserted boolean;
begin
  if not app.is_admin() then raise exception '管理者権限が必要です'; end if;
  if nullif(btrim(p_account_label),'') is null or length(p_account_label)>120 then raise exception 'アカウント名が不正です'; end if;
  if p_order is null or jsonb_typeof(p_order)<>'object' then raise exception '注文の形式が不正です'; end if;
  v_id := lower(nullif(btrim(p_order->>'order_id'),''));
  v_title := nullif(btrim(p_order->>'title'),'');
  v_url := nullif(btrim(p_order->>'item_url'),'');
  if v_id is null or v_id !~ '^[a-z0-9][a-z0-9_-]{0,60}-[0-9]{4,15}$' then return jsonb_build_object('result','rejected','reason','注文番号の形が違う'); end if;
  if v_title is null or length(v_title)>500 then return jsonb_build_object('result','rejected','reason','商品名がない'); end if;
  if v_url is null or v_url !~ '^https://store\.shopping\.yahoo\.co\.jp/[A-Za-z0-9_-]+/[A-Za-z0-9_-]+\.html$' then
    return jsonb_build_object('result','rejected','reason','商品ページのURLが違う'); end if;
  if split_part(v_url,'/',4) <> regexp_replace(v_id,'-[0-9]+$','') then return jsonb_build_object('result','rejected','reason','注文番号と商品ページのストアが違う'); end if;
  if coalesce(p_order->>'purchased_at','') !~ '^\d{4}-\d{2}-\d{2}$' then return jsonb_build_object('result','rejected','reason','注文日がない'); end if;
  v_date := (p_order->>'purchased_at')::date;
  if v_date < v_day-14 or v_date > v_day then return jsonb_build_object('result','rejected','reason','注文日が対象期間（14日）外'); end if;
  if coalesce(p_order->>'cost_amount','') !~ '^\d{1,10}$' then return jsonb_build_object('result','rejected','reason','金額がない'); end if;
  v_price := (p_order->>'cost_amount')::bigint;
  v_tracking := nullif(regexp_replace(coalesce(p_order->>'tracking_no',''),'[[:space:]－-]','','g'),'');
  if v_tracking is not null and v_tracking !~ '^[0-9A-Za-z]{8,30}$' then v_tracking := null; end if;
  v_deliverer := case when jsonb_typeof(p_order->'delivery_address')='string' and length(p_order->>'delivery_address')<=300
    then app.match_delivery_staff(p_order->>'delivery_address', case when jsonb_typeof(p_order->'delivery_name')='string' and length(p_order->>'delivery_name')<=60 then p_order->>'delivery_name' end) end;

  if exists(select 1 from app.items i where i.marketplace='Yahoo！ショッピング' and i.marketplace_item_id=v_id) then
    return jsonb_build_object('result','skipped','reason','在庫に登録済み'); end if;

  select m.product_id, m.model_no, m.product_no, m.asin, m.planned_price, m.planned_payout
    into v_product_id, v_model_no, v_product_no, v_asin, v_planned_price, v_planned_payout
    from app.purchase_draft_product_match(v_title, null) m;

  insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,purchased_at,cost_amount,
      product_id,model_no,product_no,asin,planned_price,planned_payout,deliverer_id,tracking_no,tracking_recorded_at)
    values('Yahoo！ショッピング',v_id,v_url,btrim(p_account_label),v_title,v_date,v_price,
      v_product_id,v_model_no,v_product_no,v_asin,v_planned_price,v_planned_payout,v_deliverer,v_tracking,case when v_tracking is not null then now() end)
    on conflict(marketplace,marketplace_item_id,bundle_index) do update set
      cost_amount=coalesce(app.marketplace_purchase_drafts.cost_amount,excluded.cost_amount),
      purchased_at=coalesce(app.marketplace_purchase_drafts.purchased_at,excluded.purchased_at),
      deliverer_id=coalesce(app.marketplace_purchase_drafts.deliverer_id,excluded.deliverer_id),
      tracking_no=coalesce(nullif(btrim(app.marketplace_purchase_drafts.tracking_no),''),excluded.tracking_no),
      tracking_recorded_at=case when nullif(btrim(app.marketplace_purchase_drafts.tracking_no),'') is null and excluded.tracking_no is not null then now() else app.marketplace_purchase_drafts.tracking_recorded_at end,
      last_seen_at=now()
    where app.marketplace_purchase_drafts.state='draft'
    returning (xmax=0) into was_inserted;
  if not found then return jsonb_build_object('result','skipped','reason','仕入れリストで反映・削除済み'); end if;
  return jsonb_build_object('result',case when was_inserted then 'inserted' else 'refreshed' end,'deliverer',v_deliverer is not null,'tracking',v_tracking is not null);
end $$;

revoke all on function app.yahoo_shopping_purchase_context() from public;
revoke all on function app.yahoo_shopping_purchase_import(text,jsonb) from public;
grant execute on function app.yahoo_shopping_purchase_context() to authenticated;
grant execute on function app.yahoo_shopping_purchase_import(text,jsonb) to authenticated;
