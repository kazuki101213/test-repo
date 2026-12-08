-- 2026-12-08 ユーザー指示「こういうメルカリでまとめて取引の場合は、2つ商品があるから別々の仕入れリスト作ってほしい。
--   メルカリのまとめて依頼でやってるから、タイトルの多分形式的には同じになるから、それの判断で」
--   金額の分け方：「販売想定価格の比で分ける」（想定価格が無い商品があれば等分）。
-- メルカリの「まとめ買い依頼」の出品は、タイトルが「◯◯様 リクエスト N点 まとめ商品」、説明に
--   ■ 商品内容
--   ・商品1
--   ・商品2
-- と出る。仕入れリストに入ったら（金額と説明がそろった時点で）、商品ごとの行に分け、元の行は 'bundled' にして一覧から外す。
-- 分けた行は同じ商品ID（marketplace_item_id）のまま、bundle_index 1..N で区別する。

alter table app.marketplace_purchase_drafts
  add column if not exists bundle_index smallint not null default 0,
  add column if not exists bundle_parent_id uuid references app.marketplace_purchase_drafts(id);

alter table app.marketplace_purchase_drafts drop constraint if exists marketplace_purchase_drafts_marketplace_marketplace_item_id_key;
alter table app.marketplace_purchase_drafts add constraint marketplace_purchase_drafts_marketplace_item_bundle_key
  unique (marketplace, marketplace_item_id, bundle_index);
alter table app.marketplace_purchase_drafts drop constraint if exists marketplace_purchase_drafts_state_check;
alter table app.marketplace_purchase_drafts add constraint marketplace_purchase_drafts_state_check
  check (state = any (array['draft','registered','dismissed','bundled']));
alter table app.marketplace_purchase_drafts drop constraint if exists marketplace_purchase_drafts_bundle_index_check;
alter table app.marketplace_purchase_drafts add constraint marketplace_purchase_drafts_bundle_index_check
  check ((bundle_index = 0 and bundle_parent_id is null) or (bundle_index between 1 and 20 and bundle_parent_id is not null));

-- まとめ商品の行を商品ごとに分ける。分けたら分けた件数、条件がそろわなければ 0。
create or replace function app.split_bundle_purchase_draft(p_id uuid)
returns integer language plpgsql security definer set search_path to '' as $$
declare
  v_parent app.marketplace_purchase_drafts%rowtype;
  v_count integer; v_section text; v_lines text[]; v_line text;
  v_weights numeric[] := array[]::numeric[]; v_total numeric := 0; v_equal boolean := false;
  v_shares bigint[] := array[]::bigint[]; v_fracs numeric[] := array[]::numeric[]; v_rest bigint; v_pick integer;
  m record; i integer;
begin
  select * into v_parent from app.marketplace_purchase_drafts where id = p_id for update;
  if not found or v_parent.state <> 'draft' or v_parent.bundle_index <> 0 or v_parent.marketplace <> 'メルカリ'
     or v_parent.cost_amount is null or v_parent.cost_amount <= 0 or v_parent.item_description is null then return 0; end if;
  -- 一度分けた元の行（手で draft に戻した場合など）は分け直さない（Codex指摘：途中の子行が残ったまま元の行を外さない）。
  if exists (select 1 from app.marketplace_purchase_drafts c where c.bundle_parent_id = v_parent.id) then return 0; end if;
  v_count := substring(normalize(v_parent.title, NFKC) from 'リクエスト\s*([0-9]{1,2})\s*点\s*まとめ')::integer;
  if v_count is null or v_count < 2 or v_count > 20 then return 0; end if;

  -- 「■ 商品内容」から下の「・」で始まる行（次の「■」の前まで）。
  v_section := substring(v_parent.item_description from '■\s*商品内容(.*)$');
  if v_section is null then return 0; end if;
  v_section := regexp_replace(v_section, '\n\s*■.*$', '');
  select array_agg(btrim(regexp_replace(l, '^\s*[・･]\s*', '')) order by n) into v_lines
    from regexp_split_to_table(v_section, E'\\r?\\n') with ordinality t(l, n)
    where l ~ '^\s*[・･]' and btrim(regexp_replace(l, '^\s*[・･]\s*', '')) <> '';
  -- タイトルの点数と商品の行数が合わないときは分けない（読み違いで金額を割らない）。
  if coalesce(array_length(v_lines, 1), 0) <> v_count then return 0; end if;

  for i in 1..v_count loop
    select x.planned_price into m from app.purchase_draft_product_match(left(v_lines[i], 500), null) x;
    if m.planned_price is null or m.planned_price <= 0 then v_equal := true; v_weights := v_weights || 1::numeric;
    else v_weights := v_weights || m.planned_price::numeric; end if;
  end loop;
  if v_equal then v_weights := array_fill(1::numeric, array[v_count]); end if;
  select sum(w) into v_total from unnest(v_weights) w;

  -- 比で分けて円未満を切り捨て、余りの円は端数の大きい順（同じなら前の行）に1円ずつ足す。合計は元の金額と必ず同じ。
  for i in 1..v_count loop
    v_shares := v_shares || floor(v_parent.cost_amount * v_weights[i] / v_total)::bigint;
    v_fracs := v_fracs || (v_parent.cost_amount * v_weights[i] / v_total - floor(v_parent.cost_amount * v_weights[i] / v_total));
  end loop;
  v_rest := v_parent.cost_amount - (select sum(s) from unnest(v_shares) s);
  while v_rest > 0 loop
    select k into v_pick from generate_subscripts(v_fracs, 1) k order by v_fracs[k] desc, k limit 1;
    v_shares[v_pick] := v_shares[v_pick] + 1; v_fracs[v_pick] := -1; v_rest := v_rest - 1;
  end loop;

  for i in 1..v_count loop
    select x.product_id, x.model_no, x.product_no, x.asin, x.planned_price, x.planned_payout into m
      from app.purchase_draft_product_match(left(v_lines[i], 500), null) x;
    insert into app.marketplace_purchase_drafts(marketplace, marketplace_item_id, marketplace_url, account_label, title,
      purchased_at, cost_amount, product_id, model_no, product_no, asin, planned_price, planned_payout, deliverer_id,
      item_description, description_checked_at, first_seen_at, last_seen_at, bundle_index, bundle_parent_id)
    values (v_parent.marketplace, v_parent.marketplace_item_id, v_parent.marketplace_url, v_parent.account_label, left(v_lines[i], 500),
      v_parent.purchased_at, v_shares[i], m.product_id, m.model_no, m.product_no, m.asin, m.planned_price, m.planned_payout, v_parent.deliverer_id,
      v_parent.item_description, coalesce(v_parent.description_checked_at, now()), v_parent.first_seen_at, now(), i, v_parent.id)
    ;  -- 衝突したらエラーにして全体を取り消す（中途半端に分けない）。
  end loop;
  update app.marketplace_purchase_drafts set state = 'bundled' where id = v_parent.id;
  return v_count;
end $$;
revoke all on function app.split_bundle_purchase_draft(uuid) from public, anon, authenticated;

create or replace function app.split_bundle_purchase_draft_trigger()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  perform app.split_bundle_purchase_draft(new.id);
  return null;
end $$;
revoke all on function app.split_bundle_purchase_draft_trigger() from public, anon, authenticated;

drop trigger if exists marketplace_purchase_drafts_split_bundle on app.marketplace_purchase_drafts;
create trigger marketplace_purchase_drafts_split_bundle
  after insert or update on app.marketplace_purchase_drafts
  for each row
  when (new.state = 'draft' and new.bundle_index = 0 and new.marketplace = 'メルカリ' and new.title ~ 'リクエスト'
        and new.cost_amount is not null and new.item_description is not null)
  execute function app.split_bundle_purchase_draft_trigger();

-- 取り込み：衝突の判定に bundle_index を足す。元の行が分け済み（bundled）なら、分けた行の空欄（購入日・納品担当者）を埋める。
create or replace function app.extension_sync_purchase_drafts(p_marketplace text, p_account_label text, p_purchases jsonb, p_stop_on_match boolean)
returns jsonb language plpgsql security definer set search_path to '' as $function$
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
    if (p_marketplace='メルカリ' and v_url !~ '^https://jp\.mercari\.com/' and v_url !~ '^https://mercari-shops\.com/orders/[A-Za-z0-9]{16,40}$')
      or (p_marketplace='ヤフオク' and v_url !~ '^https://(auctions|page\.auctions|contact\.auctions|buy\.auctions)\.yahoo\.co\.jp/')
      or (p_marketplace in ('ヤフフリ','PayPayフリマ') and v_url !~ '^https://paypayfleamarket(-sec)?\.yahoo\.co\.jp/')
      or (p_marketplace='ラクマ' and v_url !~ '^https://(www\.)?fril\.jp/' and v_url !~ '^https://item\.fril\.jp/') then continue; end if;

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
      insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,purchased_at,cost_amount,state,registered_item_id,product_id,model_no,product_no,asin,planned_price,planned_payout,deliverer_id)
        values(p_marketplace,v_id,v_url,btrim(p_account_label),v_title,
          case when coalesce(row_data->>'purchased_at','') ~ '^\d{4}-\d{2}-\d{2}$' then (row_data->>'purchased_at')::date else null end,
          case when coalesce(row_data->>'cost_amount','') ~ '^\d{1,10}$' then (row_data->>'cost_amount')::bigint else null end,
          'registered',v_existing_item,v_product_id,v_model_no,v_product_no,v_asin,v_planned_price,v_planned_payout,v_deliverer)
        on conflict(marketplace,marketplace_item_id,bundle_index) do nothing;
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
  return jsonb_build_object('inserted',inserted_count,'refreshed',refreshed_count,'matched_item_ids',to_jsonb(matched_item_ids));
end $function$;

-- 今ある仕入れリストのまとめ商品も分ける。
select app.split_bundle_purchase_draft(id) from app.marketplace_purchase_drafts
  where state = 'draft' and bundle_index = 0 and marketplace = 'メルカリ' and title ~ 'リクエスト';
