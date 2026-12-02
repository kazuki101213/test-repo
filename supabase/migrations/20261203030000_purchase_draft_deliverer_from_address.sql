-- 2026-12-03 ユーザー指示「仕入れリストに追加するとき、金額と納品担当者も入れて。入力を減らしたい」。
-- 拡張機能が取引画面の「お届け先」の住所を送り、ここで担当者の住所と照らして納品担当者を決める。
-- 住所そのものは保存しない（照合に使うだけ）。担当者の住所は、アスクル用の請求先情報（delivery_invoice_profiles.details.address）と、
-- そこに無い担当者の住所を入れる下の表から読む。住所の値はこのリポジトリには書かない（データベースにだけ入れる）。

create table if not exists app.staff_delivery_addresses (
  staff_id uuid primary key references app.staff(id) on delete cascade,
  address text not null check (length(btrim(address)) between 5 and 300),
  updated_at timestamptz not null default now()
);
alter table app.staff_delivery_addresses enable row level security;
revoke all on app.staff_delivery_addresses from public, anon, authenticated;
drop policy if exists staff_delivery_addresses_admin on app.staff_delivery_addresses;
create policy staff_delivery_addresses_admin on app.staff_delivery_addresses
  for all to authenticated using (app.is_admin()) with check (app.is_admin());
grant select, insert, update, delete on app.staff_delivery_addresses to authenticated;

-- 住所の書き方をそろえる：全角→半角、空白・改行を除く、丁目・番地・番→「-」、号は除く、数字の間の長音・ダッシュ→「-」、郵便番号は除く。
create or replace function app.normalize_delivery_address(p_address text)
returns text language sql immutable set search_path to '' as $$
  select nullif(
    regexp_replace(
      regexp_replace(
        regexp_replace(
          regexp_replace(
            regexp_replace(normalize(coalesce(p_address,''), NFKC), '〒\s*[0-9]{3}-?[0-9]{4}', '', 'g'),
          '\s+', '', 'g'),
        '([0-9])[‐‑‒–—―ー−－-]+(?=[0-9])', '\1-', 'g'),
      '([0-9])(丁目|番地|番)(?=[0-9])', '\1-', 'g'),
    '([0-9])(丁目|番地|番|号)', '\1', 'g'),
  '');
$$;

-- お届け先の住所から納品担当者を1人に決める。都道府県〜番地（建物名の前まで）が含まれる担当者がちょうど1人のときだけ返す。
create or replace function app.match_delivery_staff(p_address text)
returns uuid language plpgsql stable security definer set search_path to '' as $$
declare v_target text := app.normalize_delivery_address(p_address); v_ids uuid[];
begin
  if v_target is null or length(v_target) < 8 then return null; end if;
  select array_agg(distinct staff_id) into v_ids from (
    select c.staff_id, substring(app.normalize_delivery_address(c.address) from '^[^0-9]*[0-9]+(?:-[0-9]+)*') as core
    from (
      select p.staff_id, p.details->>'address' as address from app.delivery_invoice_profiles p
      where nullif(btrim(p.details->>'address'),'') is not null
      union all
      select a.staff_id, a.address from app.staff_delivery_addresses a
    ) c
  ) x where x.core is not null and length(x.core) >= 8 and position(x.core in v_target) > 0;
  if coalesce(array_length(v_ids,1),0) = 1 then return v_ids[1]; end if;
  return null;
end $$;
revoke all on function app.match_delivery_staff(text) from public, anon, authenticated;
revoke all on function app.normalize_delivery_address(text) from public, anon;

alter table app.marketplace_purchase_drafts add column if not exists deliverer_id uuid references app.staff(id) on delete set null;

create or replace function app.extension_sync_purchase_drafts(p_marketplace text, p_account_label text, p_purchases jsonb, p_stop_on_match boolean)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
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
  v_best_model_length integer;
  v_best_model_count integer;
  v_deliverer uuid;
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

    -- 2026-12-03: お届け先の住所 → 納品担当者（住所は保存しない）。
    v_deliverer := case when jsonb_typeof(row_data->'delivery_address')='string' and length(row_data->>'delivery_address')<=300
      then app.match_delivery_staff(row_data->>'delivery_address') else null end;

    v_product_id := null; v_model_no := null; v_product_no := null; v_asin := null;
    v_planned_price := null; v_planned_payout := null; v_best_model_length := null; v_best_model_count := 0;
    select max(length(btrim(p.model_no))) into v_best_model_length
      from app.products p
      where p.is_active and nullif(btrim(p.model_no),'') is not null
        and position(lower(btrim(p.model_no)) in lower(v_title))>0;
    if v_best_model_length is not null then
      select count(*) into v_best_model_count from app.products p
        where p.is_active and nullif(btrim(p.model_no),'') is not null
          and length(btrim(p.model_no))=v_best_model_length
          and position(lower(btrim(p.model_no)) in lower(v_title))>0;
      if v_best_model_count=1 then
        select p.id,p.model_no,p.product_no,p.asin,p.list_price,p.payout_estimate
          into v_product_id,v_model_no,v_product_no,v_asin,v_planned_price,v_planned_payout
          from app.products p
          where p.is_active and nullif(btrim(p.model_no),'') is not null
            and length(btrim(p.model_no))=v_best_model_length
            and position(lower(btrim(p.model_no)) in lower(v_title))>0
          limit 1;
      end if;
    end if;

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
    insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,purchased_at,cost_amount,product_id,model_no,product_no,asin,planned_price,planned_payout,deliverer_id)
      values(p_marketplace,v_id,v_url,btrim(p_account_label),v_title,v_date,v_price,v_product_id,v_model_no,v_product_no,v_asin,v_planned_price,v_planned_payout,v_deliverer)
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
revoke all on function app.extension_sync_purchase_drafts(text,text,jsonb,boolean) from public, anon;
grant execute on function app.extension_sync_purchase_drafts(text,text,jsonb,boolean) to authenticated;
