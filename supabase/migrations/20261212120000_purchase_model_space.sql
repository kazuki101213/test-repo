-- 2026-12-12 ユーザー指摘「なんでこれが本体判定ではなくて、付属品判定なんですか？」
--   仕入れリストの「かなり綺麗 1TB リモコン美品 SONY BDZ-ZW 1700」（メルカリ m85671535934）が型番「未特定」で「付属品」になった。
--   出品名の型番の途中に空白（BDZ-ZW 1700）があり、商品リストの BDZ-ZW1700 と一致しなかったため。型番が無い行は、出品名に「リモコン」があると付属品と表示される。
-- 直し方：今の読み方で型番が見つからないときだけ、「ハイフンを含む型番の英字部分（BDZ-ZW など）のすぐ後の空白＋数字」の空白を詰めた文でもう一度探す。
--   「SONY 1TB」「DMR 2TB」のようなハイフンの無い語は詰めない（Codex指摘：容量の書き方を型番と取り違えない）。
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
    exit when v_len is not null or v_try > 0;
    v_try := v_try + 1;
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
