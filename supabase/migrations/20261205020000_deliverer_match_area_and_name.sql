-- 2026-12-04 ユーザー指示：仕入れリストの納品担当者を、拡張機能が読んだお届け先で決めきれるようにする。
-- 住所が番地まで一致しなくても（例：登録 837-18、お届け先 837-13）、次の順で担当者がちょうど1人に決まれば入れる。
--  1. 住所（都道府県〜番地）が一致（従来どおり。2人以上なら決めない）
--  2. 町名（最初の数字の前まで）が同じで、番地の最初の数字も同じ
--  3. 町名が同じで、お届け先の名字（名前の最初の区切りまで）で始まる担当者
-- 同じ市に同じ名字の担当者がいるため、市だけ・名字だけでは決めない。決まらなければ空（手で選ぶ）。

-- 担当者の住所（都道府県〜番地、町名、番地の最初の数字）
create or replace function app.delivery_staff_address_cores()
returns table(staff_id uuid, core text, area text, num text)
language sql stable set search_path = '' as $$
  select c.staff_id, c.core, substring(c.core from '^([^0-9]+)[0-9]'), substring(c.core from '^[^0-9]+([0-9]+)')
  from (
    select a.staff_id, substring(app.normalize_delivery_address(a.address) from '^[^0-9]*[0-9]+(?:-[0-9]+)*') as core
    from (
      select p.staff_id, p.details->>'address' as address from app.delivery_invoice_profiles p
      where nullif(btrim(p.details->>'address'),'') is not null
      union all
      select s.staff_id, s.address from app.staff_delivery_addresses s
    ) a
  ) c
  where c.core is not null;
$$;

create or replace function app.match_delivery_staff(p_address text, p_name text)
returns uuid language plpgsql stable set search_path = '' as $$
declare
  v_target text := app.normalize_delivery_address(p_address);
  v_name text := btrim(regexp_replace(regexp_replace(normalize(coalesce(p_name,''), NFKC), '\s+', ' ', 'g'), '\s*(様|さま|殿)\s*$', ''));
  v_area text; v_num text; v_surname text; v_ids uuid[];
begin
  if v_target is null or length(v_target) < 8 then return null; end if;

  -- 1. 住所が番地まで一致
  select array_agg(distinct x.staff_id) into v_ids from app.delivery_staff_address_cores() x
    where length(x.core) >= 8 and position(x.core in v_target) > 0;
  if coalesce(array_length(v_ids,1),0) = 1 then return v_ids[1]; end if;
  if coalesce(array_length(v_ids,1),0) > 1 then return null; end if;

  v_area := substring(v_target from '^([^0-9]+)[0-9]');
  v_num := substring(v_target from '^[^0-9]+([0-9]+)');
  if v_area is null or length(v_area) < 5 then return null; end if;

  -- 2. 町名と番地の最初の数字が同じ
  select array_agg(distinct x.staff_id) into v_ids from app.delivery_staff_address_cores() x
    where x.area = v_area and x.num = v_num;
  if coalesce(array_length(v_ids,1),0) = 1 then return v_ids[1]; end if;

  -- 3. 町名が同じで、名字が一致（名前に区切りがあるときだけ）
  if position(' ' in v_name) = 0 then return null; end if;
  v_surname := split_part(v_name, ' ', 1);
  if v_surname = '' or length(v_surname) > 20 then return null; end if;
  select array_agg(distinct x.staff_id) into v_ids from app.delivery_staff_address_cores() x join app.staff s on s.id = x.staff_id
    where x.area = v_area and left(s.name, length(v_surname)) = v_surname;
  if coalesce(array_length(v_ids,1),0) = 1 then return v_ids[1]; end if;
  return null;
end $$;

-- 名前なしの呼び出しは1・2段で動かす。
create or replace function app.match_delivery_staff(p_address text)
returns uuid language sql stable set search_path = '' as $$
  select app.match_delivery_staff(p_address, null::text);
$$;

revoke all on function app.delivery_staff_address_cores() from public, anon, authenticated;
revoke all on function app.match_delivery_staff(text, text) from public, anon, authenticated;
revoke all on function app.match_delivery_staff(text) from public, anon, authenticated;

-- extension_sync_purchase_drafts：お届け先の名前（delivery_name）も渡す。ほかは 20261203150000 と同じ。
CREATE OR REPLACE FUNCTION app.extension_sync_purchase_drafts(p_marketplace text, p_account_label text, p_purchases jsonb, p_stop_on_match boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  row_data jsonb;
  inserted_count integer := 0;
  refreshed_count integer := 0;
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
    if (p_marketplace='メルカリ' and v_url !~ '^https://jp\.mercari\.com/')
      or (p_marketplace='ヤフオク' and v_url !~ '^https://(auctions|page\.auctions|contact\.auctions|buy\.auctions)\.yahoo\.co\.jp/')
      or (p_marketplace in ('ヤフフリ','PayPayフリマ') and v_url !~ '^https://paypayfleamarket(-sec)?\.yahoo\.co\.jp/')
      or (p_marketplace='ラクマ' and v_url !~ '^https://(www\.)?fril\.jp/' and v_url !~ '^https://item\.fril\.jp/') then continue; end if;

    v_deliverer := case when jsonb_typeof(row_data->'delivery_address')='string' and length(row_data->>'delivery_address')<=300
      then app.match_delivery_staff(row_data->>'delivery_address', case when jsonb_typeof(row_data->'delivery_name')='string' and length(row_data->>'delivery_name')<=60 then row_data->>'delivery_name' end) else null end;

    -- 説明文：キーがあれば「読みに行った」とみなす（空でも）。最大10000文字。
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
      insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,purchased_at,cost_amount,state,registered_item_id,product_id,model_no,product_no,asin,planned_price,planned_payout,deliverer_id)
        values(p_marketplace,v_id,v_url,btrim(p_account_label),v_title,
          case when coalesce(row_data->>'purchased_at','') ~ '^\d{4}-\d{2}-\d{2}$' then (row_data->>'purchased_at')::date else null end,
          case when coalesce(row_data->>'cost_amount','') ~ '^\d{1,10}$' then (row_data->>'cost_amount')::bigint else null end,
          'registered',v_existing_item,v_product_id,v_model_no,v_product_no,v_asin,v_planned_price,v_planned_payout,v_deliverer)
        on conflict(marketplace,marketplace_item_id) do nothing;
      matched_item_ids := array_append(matched_item_ids,v_id);
      if p_stop_on_match then exit; end if;
      continue;
    end if;

    v_price := null;
    if coalesce(row_data->>'cost_amount','') ~ '^\d{1,10}$' then v_price := (row_data->>'cost_amount')::bigint; end if;
    v_date := null;
    if coalesce(row_data->>'purchased_at','') ~ '^\d{4}-\d{2}-\d{2}$' then v_date := (row_data->>'purchased_at')::date; end if;
    insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,purchased_at,cost_amount,product_id,model_no,product_no,asin,planned_price,planned_payout,deliverer_id,item_description,description_checked_at)
      values(p_marketplace,v_id,v_url,btrim(p_account_label),v_title,v_date,v_price,v_product_id,v_model_no,v_product_no,v_asin,v_planned_price,v_planned_payout,v_deliverer,v_description,case when v_description_read then now() end)
      on conflict(marketplace,marketplace_item_id) do update set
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
    end if;
  end loop;
  return jsonb_build_object('inserted',inserted_count,'refreshed',refreshed_count,'matched_item_ids',to_jsonb(matched_item_ids));
end $function$;
