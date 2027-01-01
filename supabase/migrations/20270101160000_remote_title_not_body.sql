-- リモコン・電源コードだけの出品を、対応機種の本体として仕入れリストに入れない（2027-01-01）
--   題名に「BDZ-…対応 純正リモコン」のように対応機種の型番があると、その本体の商品・型番・予定の金額が入っていた。
--   題名からの判定（purchase_draft_product_match）と、写真からの判定（variant / model）の両方で止める。
--   すでにある行は変えない。

-- リモコン・電源コードだけの出品かを、題名から見分ける。
--   purchase_title_is_accessory は「リモコン」の語があるかだけを見るので、「リモコン付き」の本体も真になる。こちらは単体の出品だけを真にする。
--   迷う題名は偽（これまでどおり本体として探す）にして、本体の行が外れないようにする。
create or replace function app.purchase_title_is_accessory_only(p_title text)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  t text := regexp_replace(upper(normalize(coalesce(p_title,''), NFKC)), '[‐‑‒–—―−]', '-', 'g');
  -- 各社のリモコンの品番（パナソニック N2QA…、ソニー RMT-…、シャープ GB…PA・AN-…RC、東芝 SE-R…）
  v_no text := '(?:(?<![A-Z0-9])(?:N2Q[AB][A-Z0-9]{5,}|RMT-?[A-Z]{1,3}[0-9]{2,}[A-Z]*|G[AB][0-9]{3}[PSW][A-Z]+|SE-?R[0-9]{4}|AN-?[0-9]{2}RC[0-9]*))';
  v_cord text := '(?:(?:電源|メガネ)\s*(?:ケ[ー-]ブル|コ[ー-]ド))';
  v_remote text := '(?:リモコン|REMOTE\s*CONTROL(?:LER)?)';
  v_word text := '(?:純正|正規|新品|中古|美品|社外|互換|汎用|代用|テレビ|TV|BD|DVD|HDD|BLU-?RAY|ブル[ー-]レイ|ディスク|レコ[ー-]ダ[ー-]?|プレ[ーイ-]ヤ[ー-]?|SONY|ソニ[ー-]|SHARP|シャ[ー-]プ|AQUOS|アクオス|PANASONIC|パナソニック|DIGA|ディ[ー-]ガ|TOSHIBA|東芝|REGZA|レグザ)';
  v_gap text := '[^A-Z0-9ぁ-んァ-ヶ一-龠ー]*';
  v_part text;
begin
  v_part := '(?:' || v_remote || '|' || v_cord || '|' || v_no || ')';
  if t !~ v_part then return false; end if;

  -- 本体の出品の書き方：容量・年製・番組数・B-CAS・通電・取説・HDMI、リモコンと電源コードの両方、「リモコン付き／なし」、「本体＋リモコン」
  if t ~ '(?<![A-Z0-9])[0-9]+(?:\.[0-9]+)?\s*[TG]B(?![A-Z0-9])|[0-9]\s*年\s*製|[0-9]\s*番組|B-?CAS|通電|取説|取扱説明書|HDMI' then return false; end if;
  if t ~ v_cord and (t ~ v_remote or t ~ v_no) then return false; end if;
  if t ~ (v_part || '[\s)\]】」』★☆]*(?:が|も|は)?\s*(?:付|つき|ツキ|有(?!料)|あり|アリ|無(?!料)|なし|ナシ|ない|欠|込|セット|式)') then return false; end if;
  if t ~ ('付属[^リ]{0,6}' || v_remote || '\s*(?:のみ|だけ)') then return false; end if;
  if t ~ ('(?:[+&]|(?<!リモコン)(?<!リモコン )本体[\s、・/と]*)' || v_gap || '(?:' || v_word || '|専用|付属)*' || v_gap || v_part) then return false; end if;

  return
    -- リモコンの品番が書いてある
    t ~ v_no
    -- 「〜用リモコン」「〜用 純正テレビリモコン」「〜用 電源コード」
    or t ~ ('(?<!家庭)(?<!業務)(?<!録画)(?<!使)(?<!利)(?<!信)(?<!専)用の?' || v_gap || '(?:' || v_word || v_gap || ')*(?:' || v_remote || '|' || v_cord || ')')
    or t ~ ('[A-Z0-9]専用の?' || v_gap || '(?:' || v_word || v_gap || ')*(?:' || v_remote || '|' || v_cord || ')')
    -- 「BDZ-FT1000対応 … リモコン」
    or t ~ ('(?<![A-Z0-9])[A-Z0-9]*[A-Z][A-Z0-9]*-[A-Z0-9]*[0-9]{3,}[A-Z0-9]*\s*(?:など|等)?\s*に?対応.*' || '(?:' || v_remote || '|' || v_cord || ')')
    -- 「リモコン単品」「リモコンのみ」
    or t ~ (v_remote || '\s*(?:単品|のみ|だけ)(?!\s*(?:付|つき|有|あり|無|なし|欠|ない))') or t ~ (v_cord || '\s*単品')
    -- 「【シャープ 純正 リモコン】…」のように、題名の先頭が純正リモコン
    or t ~ ('^' || v_gap || '(?:' || v_word || v_gap || ')*純正' || v_gap || '(?:' || v_word || v_gap || ')*' || v_remote);
end $$;

revoke all on function app.purchase_title_is_accessory_only(text) from public, anon;
grant execute on function app.purchase_title_is_accessory_only(text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION app.purchase_draft_product_match(p_title text, p_description text, OUT product_id uuid, OUT model_no text, OUT product_no integer, OUT asin character, OUT planned_price bigint, OUT planned_payout bigint)
 RETURNS record
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare v_labeled text; v_pick uuid;
begin
  -- 2027-01-01：リモコン・電源コードだけの出品は、題名にある対応機種の型番を本体として当てない。
  if app.purchase_title_is_accessory_only(p_title) then return; end if;
  select m.* into product_id, model_no, product_no, asin, planned_price, planned_payout from app.purchase_text_product_match(p_title) m;
  -- 2026-12-18：同じ型番の色違いで決まらないときは、題名の色で選ぶ。
  if product_id is null then
    v_pick := app.purchase_variant_by_title_color(p_title);
    if v_pick is not null then
      select p.id, btrim(p.model_no), p.product_no, p.asin, p.list_price, p.payout_estimate
        into product_id, model_no, product_no, asin, planned_price, planned_payout
        from app.products p where p.id = v_pick;
      return;
    end if;
  end if;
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
end $function$;

CREATE OR REPLACE FUNCTION app.purchase_draft_variant_targets(p_marketplace text, p_account_label text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if not(auth.uid() is not null and app.is_admin()) then raise exception '管理者認証が必要です'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'marketplace_item_id',t.marketplace_item_id,'marketplace_url',t.marketplace_url,'title',t.title))
   from (select d.id, d.marketplace_item_id, d.marketplace_url, d.title
     from app.marketplace_purchase_drafts d
     where d.state = 'draft' and d.product_id is null and d.variant_checked_at is null
       and (d.marketplace = p_marketplace or (p_marketplace in ('ヤフフリ','PayPayフリマ') and d.marketplace in ('ヤフフリ','PayPayフリマ')))
       and d.account_label = p_account_label
       and d.first_seen_at > now() - interval '14 days'
       and nullif(btrim(d.marketplace_url),'') is not null
       and d.variant_attempts < 3
       and (d.variant_attempted_at is null or d.variant_attempted_at < now() - interval '1 hour')
       and not app.purchase_title_is_accessory_only(d.title)
       and ((select count(*) from app.purchase_text_variant_candidates(d.title)) >= 2
            or (d.model_no is null and not app.purchase_title_is_accessory(d.title)
                and (d.description_checked_at is not null or d.marketplace = 'ヤフオク')))
     order by d.variant_attempted_at nulls first, d.first_seen_at
     limit 5) t), '[]'::jsonb);
end $function$;

CREATE OR REPLACE FUNCTION app.purchase_draft_variant_apply(p_draft_id uuid, p_product_id uuid, p_reason text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare d record; c record; v_title_keys text[]; v_rows integer;
begin
  select * into d from app.marketplace_purchase_drafts where id = p_draft_id for update;
  if not found or d.state <> 'draft' or d.product_id is not null or d.variant_checked_at is not null then return false; end if;
  if app.purchase_title_is_accessory_only(d.title) then return false; end if;
  if p_product_id is not null then
    select * into c from app.purchase_text_variant_candidates(d.title) x where x.product_id = p_product_id;
    if not found or (select count(*) from app.purchase_text_variant_candidates(d.title)) < 2 then
      raise exception '候補にない商品です';
    end if;
    v_title_keys := app.text_color_keys(d.title);
    if cardinality(v_title_keys) > 0 and not (v_title_keys <@ c.color_keys) then
      update app.marketplace_purchase_drafts set variant_checked_at = now(), variant_reason = '題名の色と写真の判定が食い違うため未特定'
       where id = p_draft_id;
      return true;
    end if;
    update app.marketplace_purchase_drafts set
      product_id = c.product_id, model_no = c.model_no, product_no = coalesce(product_no, c.product_no), asin = coalesce(asin, c.asin),
      planned_price = coalesce(planned_price, c.planned_price), planned_payout = coalesce(planned_payout, c.planned_payout),
      variant_checked_at = now(), variant_reason = left(coalesce(nullif(btrim(p_reason),''), '写真で判定'), 120)
     where id = p_draft_id and state = 'draft' and product_id is null;
  else
    update app.marketplace_purchase_drafts set variant_checked_at = now(), variant_reason = left(coalesce(nullif(btrim(p_reason),''), '写真でも判定できず'), 120)
     where id = p_draft_id and state = 'draft' and product_id is null;
  end if;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end $function$;

CREATE OR REPLACE FUNCTION app.purchase_draft_model_apply(p_draft_id uuid, p_model text, p_reason text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare d record; m record; v_model text := app.purchase_model_key(p_model); v_title text; v_tok text; v_reason text; v_rows integer;
begin
  select * into d from app.marketplace_purchase_drafts where id = p_draft_id for update;
  if not found or d.state <> 'draft' or d.product_id is not null or d.model_no is not null or d.variant_checked_at is not null then return false; end if;
  if app.purchase_title_is_accessory_only(d.title) then return false; end if;
  if v_model = '' or v_model !~ '[0-9]' or v_model !~ '[A-Z]' or length(v_model) < 4 or length(v_model) > 30 then
    v_reason := coalesce(nullif(btrim(p_reason),''), '写真でも型番を読めず');
  else
    select * into m from app.purchase_text_product_match(v_model);
    if m.model_no is null or app.purchase_model_key(m.model_no) <> v_model then
      v_reason := '写真の型番 ' || v_model || ' は商品リストにないため未特定';
    else
      -- 題名に型番らしい文字（英字と数字を含み、ハイフンでつながる4文字以上）があれば、読んだ型番の頭と合うものだけ認める。
      v_title := upper(normalize(coalesce(d.title,''), NFKC));
      for v_tok in select (regexp_matches(v_title, '[A-Z0-9]+(?:-[A-Z0-9]+)+', 'g'))[1] loop
        if length(v_tok) >= 4 and v_tok ~ '[A-Z]' and v_tok ~ '[0-9]'
           and not (v_model like v_tok || '%' or v_tok like v_model || '%') then
          v_reason := '題名の型番（' || v_tok || '）と写真の型番 ' || v_model || ' が食い違うため未特定';
          exit;
        end if;
      end loop;
    end if;
  end if;
  if v_reason is not null then
    update app.marketplace_purchase_drafts set variant_checked_at = now(), variant_reason = left(v_reason, 120)
     where id = p_draft_id and state = 'draft' and product_id is null and model_no is null;
  else
    update app.marketplace_purchase_drafts set
      product_id = m.product_id, model_no = m.model_no, product_no = coalesce(product_no, m.product_no), asin = coalesce(asin, m.asin),
      planned_price = coalesce(planned_price, m.planned_price), planned_payout = coalesce(planned_payout, m.planned_payout),
      variant_checked_at = now(), variant_reason = left('写真の型番ラベルで判定：' || coalesce(nullif(btrim(p_reason),''), m.model_no), 120)
     where id = p_draft_id and state = 'draft' and product_id is null and model_no is null;
  end if;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end $function$;
