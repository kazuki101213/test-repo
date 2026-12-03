-- 2026-12-03 ユーザー指示「特定できてないってことはエラーなので、仕組みをまず改善させてください。どこが原因で未特定だったのかを改善してください」
-- 仕入れリストの販売想定価格・振込想定金額が「未特定」になる原因（過去60日を調べた結果）：
--  1. 型番を「商品名」からしか探していなかった。メルカリでは商品名に型番がなく、説明文にだけ書かれている出品がある
--     （例：「Panasonic おうちクラウドDIGA ディーガ」→ 説明文に「型番：DMR-BRT1060」）。
--     → 拡張機能が商品ページの説明文を読んで渡し、商品名で見つからないときは説明文からも探す。
--  2. 商品マスタに同じ型番が複数行ある（色違いなど）と、1件に決められず全部空のままだった。
--     → 型番と販売想定価格・振込想定金額がすべて同じなら、型番と金額は埋める（どの行かは決めない）。
--  3. 仕入れリストに入った後で商品マスタに型番が登録されても、入り直さなかった。
--     → 商品マスタが変わったら、仕入れリストに残っている未特定の分を探し直す。
-- リモコン・電源ケーブル（付属品）は販売想定価格を持たないので、説明文（対応機種が書かれている）からは探さない。

alter table app.marketplace_purchase_drafts
  add column if not exists item_description text,
  add column if not exists description_checked_at timestamptz;

comment on column app.marketplace_purchase_drafts.item_description is '商品ページの説明文（型番を探すため。最大10000文字）';
comment on column app.marketplace_purchase_drafts.description_checked_at is '拡張機能が商品ページの説明文を読みに行った日時（読めなかった場合も入る）';

-- 付属品（リモコン・電源ケーブル）らしい商品名か。画面側 packages/shared/src/purchaseKind.ts と同じ言葉。
create or replace function app.purchase_title_is_accessory(p_title text)
 returns boolean language sql immutable set search_path to '' as $$
  select normalize(coalesce(p_title,''), NFKC) ~* '(リモコン|remote\s*control|電源\s*(ケーブル|コード)|メガネ\s*(ケーブル|コード))';
$$;

-- 文から商品マスタの型番を探す（いちばん長く一致した型番。1件に決まらないときは、型番と金額が全部同じ場合だけ型番と金額を返す）。
create or replace function app.purchase_text_product_match(p_text text,
  out product_id uuid, out model_no text, out product_no integer, out asin char(10), out planned_price bigint, out planned_payout bigint)
 language plpgsql stable set search_path to '' as $$
declare v_text text := lower(normalize(coalesce(p_text,''), NFKC)); v_len integer; v_count integer; v_models integer; v_prices integer;
begin
  if btrim(v_text) = '' then return; end if;
  select max(length(k)) into v_len from (
    select lower(normalize(btrim(p.model_no), NFKC)) k from app.products p
    where p.is_active and nullif(btrim(p.model_no),'') is not null) m
  where position(k in v_text) > 0;
  if v_len is null then return; end if;
  select count(*), count(distinct k), count(distinct (p.list_price, p.payout_estimate))
    into v_count, v_models, v_prices
    from (select p2.*, lower(normalize(btrim(p2.model_no), NFKC)) k from app.products p2
          where p2.is_active and nullif(btrim(p2.model_no),'') is not null) p
    where length(p.k) = v_len and position(p.k in v_text) > 0;
  if v_count = 1 then
    select p.id, p.model_no, p.product_no, p.asin, p.list_price, p.payout_estimate
      into product_id, model_no, product_no, asin, planned_price, planned_payout
      from app.products p
      where p.is_active and nullif(btrim(p.model_no),'') is not null
        and length(lower(normalize(btrim(p.model_no), NFKC))) = v_len
        and position(lower(normalize(btrim(p.model_no), NFKC)) in v_text) > 0
      limit 1;
  elsif v_models = 1 and v_prices = 1 then
    select btrim(p.model_no), p.list_price, p.payout_estimate
      into model_no, planned_price, planned_payout
      from app.products p
      where p.is_active and nullif(btrim(p.model_no),'') is not null
        and length(lower(normalize(btrim(p.model_no), NFKC))) = v_len
        and position(lower(normalize(btrim(p.model_no), NFKC)) in v_text) > 0
      order by p.product_no nulls last limit 1;
  end if;
end $$;

-- 説明文に出てくる型番が1種類だけか（ほかの型番の一部になっている短い型番は数えない）。
-- 「対応機種」「関連商品」など別の型番が書かれた説明文から、誤って型番を付けないため（Codex検証の指摘）。
create or replace function app.purchase_text_single_model(p_text text)
 returns boolean language sql stable set search_path to '' as $$
  with t as (select lower(normalize(coalesce(p_text,''), NFKC)) v),
  found as (select distinct lower(normalize(btrim(p.model_no), NFKC)) k from app.products p, t
    where p.is_active and nullif(btrim(p.model_no),'') is not null and position(lower(normalize(btrim(p.model_no), NFKC)) in t.v) > 0)
  select count(*) = 1 from found f where not exists (select 1 from found g where g.k <> f.k and position(f.k in g.k) > 0);
$$;

-- 商品名 → （付属品でなければ）説明文 の順で探す。
-- 説明文は「型番」「品番」「型式」の行を先に見る。その行がなければ説明文全体を見るが、別の型番が2種類以上あれば決めない。
create or replace function app.purchase_draft_product_match(p_title text, p_description text,
  out product_id uuid, out model_no text, out product_no integer, out asin char(10), out planned_price bigint, out planned_payout bigint)
 language plpgsql stable set search_path to '' as $$
declare v_labeled text;
begin
  select m.* into product_id, model_no, product_no, asin, planned_price, planned_payout from app.purchase_text_product_match(p_title) m;
  if model_no is null and not app.purchase_title_is_accessory(p_title) and nullif(btrim(coalesce(p_description,'')),'') is not null then
    select string_agg(line, E'\n') into v_labeled
      from regexp_split_to_table(normalize(p_description, NFKC), E'\n') line
      where line ~ '(型番|品番|型式)';
    if v_labeled is not null and app.purchase_text_single_model(v_labeled) then
      select m.* into product_id, model_no, product_no, asin, planned_price, planned_payout from app.purchase_text_product_match(v_labeled) m;
    elsif v_labeled is null and app.purchase_text_single_model(p_description) then
      select m.* into product_id, model_no, product_no, asin, planned_price, planned_payout from app.purchase_text_product_match(p_description) m;
    end if;
  end if;
end $$;

-- 拡張機能が説明文を読みに行くべきか（商品名で型番が決まらない本体）。
create or replace function app.purchase_title_identifies_model(p_title text)
 returns jsonb language plpgsql stable set search_path to '' as $$
begin
  if not app.is_admin() then raise exception '管理者権限が必要です'; end if;
  return jsonb_build_object(
    'identified', (select m.model_no is not null from app.purchase_text_product_match(p_title) m),
    'accessory', app.purchase_title_is_accessory(p_title));
end $$;
revoke all on function app.purchase_title_identifies_model(text) from public, anon;
grant execute on function app.purchase_title_identifies_model(text) to authenticated;

-- 仕入れリストに残っていて、型番が未特定の本体のうち、まだ説明文を読んでいないもの（メルカリ・Yahoo!フリマ）は、次の取り込みでもう一度読む。
create or replace function app.purchase_draft_needs_model_check(p_marketplace text, p_state text, p_model_no text, p_title text, p_checked timestamptz)
 returns boolean language sql immutable set search_path to '' as $$
  select p_state='draft' and p_marketplace in ('メルカリ','ヤフフリ','PayPayフリマ')
    and p_model_no is null and p_checked is null and not app.purchase_title_is_accessory(p_title);
$$;
revoke all on function app.purchase_draft_needs_model_check(text,text,text,text,timestamptz) from public, anon;
grant execute on function app.purchase_draft_needs_model_check(text,text,text,text,timestamptz) to authenticated;

create or replace function app.marketplace_purchase_context(p_marketplace text)
 returns jsonb
 language plpgsql
 stable
 set search_path to ''
as $function$
declare v_site text := case when p_marketplace='PayPayフリマ' then 'ヤフフリ' else p_marketplace end;
  v_day date := (now() at time zone 'Asia/Tokyo')::date; v_ids jsonb; v_inventory_ids jsonb;
begin
  if not app.is_admin() then raise exception '管理者権限が必要です'; end if;
  if v_site not in ('メルカリ','ヤフオク','ヤフフリ','ラクマ') then raise exception '対象外の仕入先です'; end if;
  select coalesce(jsonb_agg(distinct id),'[]'::jsonb) into v_ids from (
    select marketplace_item_id as id from app.items where marketplace_item_id is not null
      and (marketplace::text=v_site or (v_site='ヤフフリ' and marketplace='PayPayフリマ'))
    union select d.marketplace_item_id from app.marketplace_purchase_drafts d
      where (d.marketplace::text=v_site or (v_site='ヤフフリ' and d.marketplace='PayPayフリマ'))
        and not (app.purchase_draft_needs_refill(d.marketplace::text, d.state, d.purchased_at, d.cost_amount, d.deliverer_id))
        and not (app.purchase_draft_needs_model_check(d.marketplace::text, d.state, d.model_no, d.title, d.description_checked_at))
  ) known;
  select coalesce(jsonb_agg(distinct marketplace_item_id),'[]'::jsonb) into v_inventory_ids from app.items where marketplace_item_id is not null and (marketplace::text=v_site or (v_site='ヤフフリ' and marketplace='PayPayフリマ'));
  return jsonb_build_object('inventoryIds',v_inventory_ids,'day',v_day,'cutoff',(v_day-14),'knownIds',v_ids);
end $function$;

create or replace function app.marketplace_purchase_import(p_marketplace text, p_account_label text, p_purchases jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare v_site text := case when p_marketplace='PayPayフリマ' then 'ヤフフリ' else p_marketplace end;
  v_day date := (now() at time zone 'Asia/Tokyo')::date;
  v_cutoff date := (v_day-14); r jsonb; v_id text; v_date date;
  v_inserted int := 0; v_refreshed int := 0; v_skipped int := 0; v_rejected int := 0; v_result jsonb;
begin
  if not app.is_admin() then raise exception '管理者権限が必要です'; end if;
  if v_site not in ('メルカリ','ヤフオク','ヤフフリ','ラクマ') then raise exception '対象外の仕入先です'; end if;
  if p_purchases is null or jsonb_typeof(p_purchases)<>'array' or jsonb_array_length(p_purchases)>500 then
    raise exception '購入履歴の形式または件数が不正です'; end if;
  for r in select value from jsonb_array_elements(p_purchases) loop
    v_id := nullif(btrim(r->>'marketplace_item_id'),''); v_date := null;
    begin
      if coalesce(r->>'purchased_at','') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then v_date := (r->>'purchased_at')::date; end if;
    exception when datetime_field_overflow or invalid_datetime_format then v_date := null; end;
    if coalesce((r->>'cancelled')::boolean,false) or v_id is null or v_date is null or v_date<v_cutoff or v_date>v_day then v_rejected:=v_rejected+1; continue; end if;
    if r->>'marketplace_url' <> (case v_site when 'メルカリ' then 'https://jp.mercari.com/item/' when 'ヤフオク' then 'https://auctions.yahoo.co.jp/jp/auction/' when 'ヤフフリ' then 'https://paypayfleamarket.yahoo.co.jp/item/' when 'ラクマ' then 'https://item.fril.jp/' end || v_id) then v_rejected:=v_rejected+1; continue; end if;
    if exists(select 1 from app.items where marketplace_item_id=v_id
      and (marketplace::text=v_site or (v_site='ヤフフリ' and marketplace='PayPayフリマ')))
      or exists(select 1 from app.marketplace_purchase_drafts d where d.marketplace_item_id=v_id
      and (d.marketplace::text=v_site or (v_site='ヤフフリ' and d.marketplace='PayPayフリマ'))
      and not app.purchase_draft_needs_refill(d.marketplace::text, d.state, d.purchased_at, d.cost_amount, d.deliverer_id)
      and not app.purchase_draft_needs_model_check(d.marketplace::text, d.state, d.model_no, d.title, d.description_checked_at)) then
      v_skipped:=v_skipped+1; continue; end if;
    v_result := app.extension_sync_purchase_drafts(v_site,p_account_label,jsonb_build_array(r),false);
    if coalesce((v_result->>'inserted')::int,0)>0 then v_inserted:=v_inserted+1;
    elsif coalesce((v_result->>'refreshed')::int,0)>0 then v_refreshed:=v_refreshed+1; v_skipped:=v_skipped+1;
    elsif jsonb_array_length(coalesce(v_result->'matched_item_ids','[]'::jsonb))>0 then v_skipped:=v_skipped+1;
    else v_rejected:=v_rejected+1; end if;
  end loop;
  return jsonb_build_object('inserted',v_inserted,'refreshed',v_refreshed,'skipped',v_skipped,'rejected',v_rejected);
end $function$;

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
      then app.match_delivery_staff(row_data->>'delivery_address') else null end;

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

-- 商品マスタが変わったら、仕入れリストに残っている型番未特定の分を探し直す（空の欄だけ埋める）。
create or replace function app.rematch_unidentified_purchase_drafts()
 returns integer language plpgsql security definer set search_path to '' as $$
declare v_count integer;
begin
  with matched as (
    select d.id, m.* from app.marketplace_purchase_drafts d
    cross join lateral app.purchase_draft_product_match(d.title, d.item_description) m
    where d.state='draft' and d.model_no is null and m.model_no is not null)
  update app.marketplace_purchase_drafts d set
    product_id=coalesce(d.product_id, matched.product_id), model_no=matched.model_no,
    product_no=coalesce(d.product_no, matched.product_no), asin=coalesce(d.asin, matched.asin),
    planned_price=coalesce(d.planned_price, matched.planned_price), planned_payout=coalesce(d.planned_payout, matched.planned_payout)
  from matched where matched.id=d.id;
  get diagnostics v_count = row_count;
  return v_count;
end $$;
revoke all on function app.rematch_unidentified_purchase_drafts() from public, anon, authenticated;

create or replace function app.products_rematch_purchase_drafts()
 returns trigger language plpgsql security definer set search_path to '' as $$
begin
  perform app.rematch_unidentified_purchase_drafts();
  return null;
end $$;
revoke all on function app.products_rematch_purchase_drafts() from public, anon, authenticated;

drop trigger if exists products_rematch_purchase_drafts on app.products;
create trigger products_rematch_purchase_drafts
  after insert or update of model_no, is_active, list_price, payout_estimate on app.products
  for each statement execute function app.products_rematch_purchase_drafts();

-- 今ある未特定の分も探し直す。
select app.rematch_unidentified_purchase_drafts();

revoke all on function app.purchase_title_is_accessory(text) from public, anon;
revoke all on function app.purchase_text_product_match(text) from public, anon;
revoke all on function app.purchase_draft_product_match(text,text) from public, anon;
revoke all on function app.purchase_text_single_model(text) from public, anon;
grant execute on function app.purchase_text_single_model(text) to authenticated;
grant execute on function app.purchase_title_is_accessory(text) to authenticated;
grant execute on function app.purchase_text_product_match(text) to authenticated;
grant execute on function app.purchase_draft_product_match(text,text) to authenticated;
