-- 2026-12-27 ユーザー指摘「写真でも判定できず（候補が同一商品名のため特定できません）…同じ商品があるってどういうこと？」
--   同じ商品（ASIN）が長部一輝と石嶋俊紀の両方の商品リストにあると、仕入れリストの照合が「候補が2つある」とみなし、
--   商品もASINも入らず、色違いを見分けるための写真の判定に回っていた（写真では区別できない）。
--   ・同じASINの2件は1つの商品として数える。ASINがちがう色違い・種類違いは、今までどおり写真の判定に回す
--   ・入れる商品は、その行の仕入担当者の商品リストの分。その人のリストに無ければ、もう1人の分

CREATE OR REPLACE FUNCTION app.purchase_text_product_match(p_text text, OUT product_id uuid, OUT model_no text, OUT product_no integer, OUT asin character, OUT planned_price bigint, OUT planned_payout bigint)
 RETURNS record
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare v_text text := lower(normalize(coalesce(p_text,''), NFKC)); v_len integer; v_count integer; v_models integer; v_prices integer; v_try integer := 0; v_pick uuid;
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
  -- 2026-12-27：同じASINが2人の商品リストにあるときは1つの商品として数える（アプリの持ち主の商品リストの分を使う）。
  --   仕入担当者がもう1人のときは、仕入れリストに入れるときにその人の分へ付け替える（use_purchaser_product_for_draft）。
  select count(*), count(distinct c.k), count(distinct (c.list_price, c.payout_estimate)), (array_agg(c.id order by c.product_no nulls last, c.id))[1]
    into v_count, v_models, v_prices, v_pick
    from (select distinct on (p.asin) p.id, p.product_no, p.list_price, p.payout_estimate, lower(normalize(btrim(p.model_no), NFKC)) k
            from app.products p
           where p.is_active and nullif(btrim(p.model_no),'') is not null
             and length(lower(normalize(btrim(p.model_no), NFKC))) = v_len
             and position(lower(normalize(btrim(p.model_no), NFKC)) in v_text) > 0
           order by p.asin, (p.owner_staff_id is not distinct from app.owner_staff_id()) desc, p.created_at, p.id) c;
  if v_count = 1 then
    select p.id, p.model_no, p.product_no, p.asin, p.list_price, p.payout_estimate
      into product_id, model_no, product_no, asin, planned_price, planned_payout
      from app.products p where p.id = v_pick;
  elsif v_models = 1 and v_prices = 1 then
    select btrim(p.model_no), p.list_price, p.payout_estimate
      into model_no, planned_price, planned_payout
      from app.products p where p.id = v_pick;
  end if;
end $function$;

CREATE OR REPLACE FUNCTION app.purchase_text_variant_candidates(p_text text)
 RETURNS TABLE(product_id uuid, model_no text, product_no integer, asin character, planned_price bigint, planned_payout bigint, label text, color_keys text[])
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare v_text text := lower(normalize(coalesce(p_text,''), NFKC)); v_len integer; v_try integer := 0; v_models integer;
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
  select count(distinct lower(normalize(btrim(p.model_no), NFKC))) into v_models from app.products p
   where p.is_active and nullif(btrim(p.model_no),'') is not null
     and length(lower(normalize(btrim(p.model_no), NFKC))) = v_len and position(lower(normalize(btrim(p.model_no), NFKC)) in v_text) > 0;
  if v_models <> 1 then return; end if;
  return query
    select p.id, btrim(p.model_no), p.product_no, p.asin, p.list_price, p.payout_estimate,
           concat_ws(' ', nullif(btrim(p.maker),''), nullif(btrim(p.color),''), nullif(btrim(p.variant_label),'')),
           app.text_color_keys(concat_ws(' ', p.maker, p.color, p.variant_label), true)
      from app.products p
     where p.is_active and nullif(btrim(p.model_no),'') is not null
       and length(lower(normalize(btrim(p.model_no), NFKC))) = v_len and position(lower(normalize(btrim(p.model_no), NFKC)) in v_text) > 0
       -- 2026-12-27：同じASINが2人の商品リストにあるときは、持ち主の商品リストの分だけを候補にする（色・種類の違いではない）。
       and p.id = (select s.id from app.products s
                    where s.asin = p.asin and s.is_active and lower(normalize(btrim(s.model_no), NFKC)) = lower(normalize(btrim(p.model_no), NFKC))
                    order by (s.owner_staff_id is not distinct from app.owner_staff_id()) desc, s.created_at, s.id limit 1)
       and (select count(distinct q.asin) from app.products q where q.is_active and lower(normalize(btrim(q.model_no), NFKC)) = lower(normalize(btrim(p.model_no), NFKC))) > 1
     order by p.product_no nulls last, p.id;
end $function$;

-- 仕入れリストの商品を、仕入担当者の商品リストの同じASINの商品にそろえる（仕入担当者を選び直したときも）。
-- 仕入担当者 → 商品リストの決め方は在庫と同じ（catalog_owner_for_staff）。自動で入れた販売予定・振込予定だけを新しい商品の値にする。
create or replace function app.use_purchaser_product_for_draft()
returns trigger language plpgsql security definer set search_path to '' as $function$
declare v_owner uuid; v_old app.products; v_new app.products;
begin
  -- 商品が決まったら、前に残った「写真でも判定できず」などの文字を消す（同じ更新で新しい理由を入れたときは残す）。
  if tg_op = 'UPDATE' and old.product_id is null and new.product_id is not null and new.variant_reason is not distinct from old.variant_reason then
    new.variant_reason := null;
  end if;
  if new.state <> 'draft' or new.product_id is null or new.purchaser_id is null then return new; end if;
  select * into v_old from app.products where id = new.product_id;
  if not found or v_old.asin is null then return new; end if;
  v_owner := app.catalog_owner_for_staff(new.purchaser_id);
  if v_owner is null or v_old.owner_staff_id is not distinct from v_owner then return new; end if;
  select * into v_new from app.products where asin = v_old.asin and owner_staff_id = v_owner and is_active limit 1;
  if not found then return new; end if;
  new.product_id := v_new.id;
  if new.product_no is not distinct from v_old.product_no then new.product_no := v_new.product_no; end if;
  if new.planned_price is not distinct from v_old.list_price and new.planned_payout is not distinct from v_old.payout_estimate then
    new.planned_price := v_new.list_price;
    new.planned_payout := v_new.payout_estimate;
  end if;
  return new;
end;
$function$;
revoke all on function app.use_purchaser_product_for_draft() from public, anon, authenticated;
-- 名前順で marketplace_purchase_drafts_inherit_purchaser（仕入担当者を決める）の後に動く。
drop trigger if exists marketplace_purchase_drafts_purchaser_product on app.marketplace_purchase_drafts;
create trigger marketplace_purchase_drafts_purchaser_product
before insert or update of product_id, asin, purchaser_id on app.marketplace_purchase_drafts
for each row execute function app.use_purchaser_product_for_draft();

CREATE OR REPLACE FUNCTION app.rematch_unidentified_purchase_drafts()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_count integer;
begin
  with matched as (
    select d.id, m.* from app.marketplace_purchase_drafts d
    cross join lateral app.purchase_draft_product_match(d.title, d.item_description) m
    where d.state='draft' and m.model_no is not null
      and (d.model_no is null
           -- 2026-12-27：型番は分かっているが商品が決まっていない行も、商品が1つに決まるようになったら入れる。
           or (d.product_id is null and m.product_id is not null and app.purchase_model_key(d.model_no) = app.purchase_model_key(m.model_no))))
  update app.marketplace_purchase_drafts d set
    product_id=coalesce(d.product_id, matched.product_id), model_no=coalesce(d.model_no, matched.model_no),
    product_no=coalesce(d.product_no, matched.product_no), asin=coalesce(d.asin, matched.asin),
    planned_price=coalesce(d.planned_price, matched.planned_price), planned_payout=coalesce(d.planned_payout, matched.planned_payout)
  from matched where matched.id=d.id;
  get diagnostics v_count = row_count;
  return v_count;
end $function$;

-- 今ある、商品が決まっていない行を探し直す。
select app.rematch_unidentified_purchase_drafts();
-- もう商品が決まっている行も、仕入担当者の商品リストの商品にそろえる（上のトリガーを動かすだけ。担当者は変えない）。
update app.marketplace_purchase_drafts set purchaser_id = purchaser_id where state = 'draft' and product_id is not null and purchaser_id is not null;
