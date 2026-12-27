-- 2026-12-27 ユーザー指示「なんでこれが未記入になるかわかんないんですけどこれエラーなので直してください」
--   Yahoo!フリマ2の3件が、購入日・金額・納品担当が空、商品名に「2026年12月26日 19:05 出品者の発送待ち」が付いたまま仕入れリストに入った。
-- 原因：拡張機能が午前1時の巡回を始める時、仕事の種類を2回に分けて保存していた。その間に別の処理が割り込むと、
--   取引画面を開かない古い読み取り方（一覧の文字だけ）で app.extension_sync_purchase_drafts に送っていた。
-- 直し方：拡張機能側は1回で保存するようにする。ここ（DB）でも、購入日の無い行は仕入れリストに入れない。
--   正しい取り込み（app.marketplace_purchase_import）は購入日が必ずあるので変わらない。
--   入れなかった商品は「まだ知らない商品」のままなので、次の取り込みで取引画面から読み直される。

create or replace function app.extension_sync_purchase_drafts(p_marketplace text, p_account_label text, p_purchases jsonb, p_stop_on_match boolean)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare
  row_data jsonb;
  inserted_count integer := 0;
  refreshed_count integer := 0;
  undated_count integer := 0;
  v_dated boolean;
  matched_item_ids text[] := array[]::text[];
  v_id text;
  v_title text;
  v_url text;
  v_price bigint;
  v_date date;
  v_model_no text;
  v_product_id uuid;
  v_product_no integer;
  v_asin char(10);
  v_planned_price bigint;
  v_planned_payout bigint;
  v_deliverer uuid;
  v_description text;
  v_description_read boolean;
  was_inserted boolean;
  v_existing_item uuid;
begin
  if not app.is_admin() then raise exception '管理者権限が必要です'; end if;
  if p_marketplace not in ('メルカリ','ヤフオク','ヤフフリ','PayPayフリマ','ラクマ') then raise exception '対象外の仕入先です'; end if;
  if nullif(btrim(p_account_label),'') is null or length(p_account_label)>120 then raise exception 'アカウント名が不正です'; end if;
  if jsonb_typeof(p_purchases)<>'array' or jsonb_array_length(p_purchases)>500 then raise exception '購入履歴の形式または件数が不正です'; end if;
  for row_data in select value from jsonb_array_elements(p_purchases) loop
    v_id := nullif(btrim(row_data->>'marketplace_item_id'),'');
    v_title := nullif(btrim(row_data->>'title'),'');
    v_url := nullif(btrim(row_data->>'marketplace_url'),'');
    if v_id is null or v_title is null or v_url is null or length(v_id)>200 or length(v_title)>500 or length(v_url)>2000 then continue; end if;
    if (p_marketplace='メルカリ' and v_url !~ '^https://jp\.mercari\.com/' and v_url !~ '^https://mercari-shops\.com/orders/[A-Za-z0-9]{16,40}$')
      or (p_marketplace='ヤフオク' and v_url !~ '^https://(auctions|page\.auctions|contact\.auctions|buy\.auctions)\.yahoo\.co\.jp/')
      or (p_marketplace in ('ヤフフリ','PayPayフリマ') and v_url !~ '^https://paypayfleamarket(-sec)?\.yahoo\.co\.jp/')
      or (p_marketplace='ラクマ' and v_url !~ '^https://(www\.)?fril\.jp/' and v_url !~ '^https://item\.fril\.jp/') then continue; end if;

    v_dated := coalesce(row_data->>'purchased_at','') ~ '^\d{4}-\d{2}-\d{2}$';

    v_deliverer := case when jsonb_typeof(row_data->'delivery_address')='string' and length(row_data->>'delivery_address')<=300
      then app.match_delivery_staff(row_data->>'delivery_address', case when jsonb_typeof(row_data->'delivery_name')='string' and length(row_data->>'delivery_name')<=60 then row_data->>'delivery_name' end) else null end;

    v_description_read := jsonb_typeof(row_data->'description') in ('string','null') and row_data ? 'description';
    v_description := case when jsonb_typeof(row_data->'description')='string' then nullif(left(btrim(row_data->>'description'),10000),'') else null end;

    select m.product_id, m.model_no, m.product_no, m.asin, m.planned_price, m.planned_payout
      into v_product_id, v_model_no, v_product_no, v_asin, v_planned_price, v_planned_payout
      from app.purchase_draft_product_match(v_title, v_description) m;

    select i.id into v_existing_item from app.items i
      where i.marketplace_item_id=v_id
        and (i.marketplace::text=p_marketplace or (p_marketplace in ('ヤフフリ','PayPayフリマ') and i.marketplace in ('ヤフフリ','PayPayフリマ')))
      order by i.created_at desc limit 1;
    if v_existing_item is not null then
      if v_dated then
      insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,purchased_at,cost_amount,state,registered_item_id,product_id,model_no,product_no,asin,planned_price,planned_payout,deliverer_id)
        values(p_marketplace,v_id,v_url,btrim(p_account_label),v_title,
          case when coalesce(row_data->>'purchased_at','') ~ '^\d{4}-\d{2}-\d{2}$' then (row_data->>'purchased_at')::date else null end,
          case when coalesce(row_data->>'cost_amount','') ~ '^\d{1,10}$' then (row_data->>'cost_amount')::bigint else null end,
          'registered',v_existing_item,v_product_id,v_model_no,v_product_no,v_asin,v_planned_price,v_planned_payout,v_deliverer)
        on conflict(marketplace,marketplace_item_id,bundle_index) do nothing;
      end if;
      matched_item_ids := array_append(matched_item_ids,v_id);
      if p_stop_on_match then exit; end if;
      continue;
    end if;

    -- 2026-12-27：購入日の無い行は一覧だけを読んだ途中の行。新しく作らず、今ある行の商品名も上書きしない。
    if not v_dated then undated_count := undated_count+1; continue; end if;

    v_price := null;
    if coalesce(row_data->>'cost_amount','') ~ '^\d{1,10}$' then v_price := (row_data->>'cost_amount')::bigint; end if;
    v_date := null;
    if coalesce(row_data->>'purchased_at','') ~ '^\d{4}-\d{2}-\d{2}$' then v_date := (row_data->>'purchased_at')::date; end if;
    insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,purchased_at,cost_amount,product_id,model_no,product_no,asin,planned_price,planned_payout,deliverer_id,item_description,description_checked_at)
      values(p_marketplace,v_id,v_url,btrim(p_account_label),v_title,v_date,v_price,v_product_id,v_model_no,v_product_no,v_asin,v_planned_price,v_planned_payout,v_deliverer,v_description,case when v_description_read then now() end)
      on conflict(marketplace,marketplace_item_id,bundle_index) do update set
        marketplace_url=excluded.marketplace_url,
        account_label=excluded.account_label,
        title=excluded.title,
        purchased_at=coalesce(excluded.purchased_at,app.marketplace_purchase_drafts.purchased_at),
        cost_amount=coalesce(excluded.cost_amount,app.marketplace_purchase_drafts.cost_amount),
        product_id=coalesce(excluded.product_id,app.marketplace_purchase_drafts.product_id),
        model_no=coalesce(excluded.model_no,app.marketplace_purchase_drafts.model_no),
        product_no=coalesce(excluded.product_no,app.marketplace_purchase_drafts.product_no),
        asin=coalesce(excluded.asin,app.marketplace_purchase_drafts.asin),
        planned_price=coalesce(excluded.planned_price,app.marketplace_purchase_drafts.planned_price),
        planned_payout=coalesce(excluded.planned_payout,app.marketplace_purchase_drafts.planned_payout),
        deliverer_id=coalesce(excluded.deliverer_id,app.marketplace_purchase_drafts.deliverer_id),
        item_description=coalesce(excluded.item_description,app.marketplace_purchase_drafts.item_description),
        description_checked_at=coalesce(excluded.description_checked_at,app.marketplace_purchase_drafts.description_checked_at),
        last_seen_at=now()
      where app.marketplace_purchase_drafts.state='draft'
      returning (xmax=0) into was_inserted;
    if found then
      if was_inserted then inserted_count := inserted_count+1;
      else refreshed_count := refreshed_count+1; end if;
    else
      -- 2026-12-08：分け済みのまとめ商品は、分けた行の空欄を埋める（金額は分けたときに決めたので変えない）。
      update app.marketplace_purchase_drafts c set
          purchased_at=coalesce(c.purchased_at,v_date),
          deliverer_id=coalesce(c.deliverer_id,v_deliverer),
          last_seen_at=now()
        from app.marketplace_purchase_drafts p
        where p.marketplace=p_marketplace and p.marketplace_item_id=v_id and p.bundle_index=0 and p.state='bundled'
          and c.bundle_parent_id=p.id and c.state='draft';
      if found then refreshed_count := refreshed_count+1; end if;
    end if;
  end loop;
  return jsonb_build_object('inserted',inserted_count,'refreshed',refreshed_count,'undated',undated_count,'matched_item_ids',to_jsonb(matched_item_ids));
end $function$;
