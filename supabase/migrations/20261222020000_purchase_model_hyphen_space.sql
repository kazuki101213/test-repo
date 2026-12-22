-- 2026-12-22 ユーザー指摘「BD-UT2200 なんでこれ判断できてないの？半角の空白があるから？」
--   仕入れリストの「SHARP ブルーレイディスクレコーダー BD- UT2200 通電確認 『ジャンク品』」（ヤフオク r1256655407）が型番「未特定」になった。
--   出品名のハイフンのすぐ後に空白（BD- UT2200）があり、商品リストの BD-UT2200 と一致しなかったため。12/12の直しは「BDZ-ZW 1700」（英字部分の後の空白）だけだった。
-- 直し方：今の読み方と12/12の読み方で型番が見つからないときだけ、英数字にはさまれたハイフンの前後の空白を詰めた文でもう一度探す。
--   それでも無ければ、ハイフンの後の数字と「英字1〜3字＋数字」の間の空白も詰める（2B-C10 BW1 → 2B-C10BW1、ヤフオク f1256076334）。
--   一致の数え方（同じ長さの型番が2つ以上なら決めない）は今までどおり。
create or replace function app.purchase_text_product_match(p_text text, OUT product_id uuid, OUT model_no text, OUT product_no integer, OUT asin character, OUT planned_price bigint, OUT planned_payout bigint)
 returns record language plpgsql stable set search_path to '' as $function$
declare v_text text := lower(normalize(coalesce(p_text,''), NFKC)); v_len integer; v_count integer; v_models integer; v_prices integer; v_try integer := 0;
begin
  if btrim(v_text) = '' then return; end if;
  loop
    select max(length(k)) into v_len from (
      select lower(normalize(btrim(p.model_no), NFKC)) k from app.products p
      where p.is_active and nullif(btrim(p.model_no),'') is not null) m
    where position(k in v_text) > 0;
    exit when v_len is not null or v_try > 2;
    v_try := v_try + 1;
    if v_try = 2 then
      -- 2回目：ハイフンの前後の空白を詰める（BD- UT2200 / BD -UT2200 → BD-UT2200）。英数字にはさまれたハイフンだけ。
      v_text := regexp_replace(v_text, '([a-z0-9])[[:space:]]*-[[:space:]]*([a-z0-9])', '\1-\2', 'g');
    elsif v_try = 3 then
      -- 3回目：ハイフンの後の数字で終わる部分と、続く「英字1〜3字＋数字」の間の空白を詰める（2B-C10 BW1 → 2B-C10BW1）。
      --   続く部分は英字で始まり、後ろが区切りのものだけ（「2TB」「HDMI1」などはつながない）。
      v_text := regexp_replace(v_text, '((?:^|[^a-z0-9])[a-z0-9]+-[a-z0-9]*[0-9])[[:space:]]+([a-z]{1,3}[0-9]{1,2})(?![a-z0-9])', '\1\2', 'g');
    end if;
    v_text := regexp_replace(v_text, '((?:^|[^a-z0-9])[a-z0-9]+-[a-z]+)[[:space:]]+([0-9])', '\1\2', 'g');
  end loop;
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
end $function$;


-- まだ在庫に反映していない仕入れリストの行で、型番が未特定のものを新しい読み方で埋め直す（型番・品番・ASINのどれかが入っている行は変えない）。
update app.marketplace_purchase_drafts d
   set product_id = m.product_id, model_no = m.model_no, product_no = m.product_no, asin = m.asin,
       planned_price = coalesce(d.planned_price, m.planned_price), planned_payout = coalesce(d.planned_payout, m.planned_payout)
  from app.marketplace_purchase_drafts d0
  cross join lateral app.purchase_draft_product_match(d0.title, d0.item_description) m
 where d.id = d0.id and d.state = 'draft' and d.product_id is null and d.model_no is null
   and d.product_no is null and d.asin is null and m.model_no is not null;
