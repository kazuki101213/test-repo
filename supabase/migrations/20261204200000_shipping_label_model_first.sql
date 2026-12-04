-- 2026-12-04 ユーザー指示（請求書のひな形）：配送費の名前は「配送費（型番、通番号）」。型番が先、通番号が後。
-- 20261204190000 で通番号を先にしていたのを直す。決め方は同じ。
-- 型番に全角のかっこや「、」があれば決めない（名前の形が崩れ、照合で通番号を読めなくなるため）。
create or replace function app.shipping_receipt_label(p_staff uuid, p_receipt uuid, p_spent date, p_amount bigint, p_text text, p_numbers text[] default '{}')
returns text language plpgsql stable security definer set search_path='' as $$
declare
 t text:=upper(normalize(coalesce(p_text,''),NFKC));
 compact text:=regexp_replace(upper(normalize(coalesce(p_text,''),NFKC)),'[[:space:]_\-‐－ー―−]','','g');
 numbers text[];
 serials integer[]; found_count integer; lot integer; model text;
begin
 if p_staff is null then return null; end if;
 -- 1) 名前の中の通番号
 select array_agg(distinct m[1]::integer) into serials
   from regexp_matches(t,'(?:^|[^0-9A-Z¥￥円\-.,])([0-9]{4})(?=[^0-9A-Z円\-.,]|$)','g') m
  where p_amount is null or m[1]::bigint<>p_amount;
 if serials is not null then
  select count(distinct (i.lot_seq,trim(p.model_no))), min(i.lot_seq), min(trim(p.model_no)) into found_count, lot, model
    from app.items i join app.products p on p.id=i.product_id
   where i.lot_seq=any(serials) and not i.is_accessory and i.deliverer_id=p_staff
     and length(trim(coalesce(p.model_no,'')))>0
     and (p_spent is null or i.purchased_at between p_spent-90 and p_spent+3);
  if found_count=1 then return case when model ~ '[（）、]' then null else format('配送費（%s、%s）',model,lot) end; end if;
  if found_count>1 then return null; end if;
 end if;
 -- 2) 写真の番号（伝票番号・注文番号）と品物の追跡番号・商品IDが同じ
 select array_agg(distinct n) into numbers
   from (select regexp_replace(upper(normalize(x,NFKC)),'[^0-9A-Z]','','g') n from unnest(coalesce(p_numbers,'{}')) x) s
  where length(n) between 8 and 30;
 if numbers is not null then
  select count(distinct (i.lot_seq,trim(p.model_no))), min(i.lot_seq), min(trim(p.model_no)) into found_count, lot, model
    from app.items i join app.products p on p.id=i.product_id
   where i.deliverer_id=p_staff and not i.is_accessory
     and length(trim(coalesce(p.model_no,'')))>0
     and (p_spent is null or i.purchased_at between p_spent-90 and p_spent+3)
     and (regexp_replace(upper(coalesce(i.tracking_no,'')),'[^0-9A-Z]','','g')=any(numbers)
       or regexp_replace(upper(coalesce(i.marketplace_item_id,'')),'[^0-9A-Z]','','g')=any(numbers));
  if found_count=1 then return case when model ~ '[（）、]' then null else format('配送費（%s、%s）',model,lot) end; end if;
  if found_count>1 then return null; end if;
 end if;
 -- 3) 型番＋着払いのメモ
 if p_spent is null then return null; end if;
 select count(distinct (i.lot_seq,trim(p.model_no))), min(i.lot_seq), min(trim(p.model_no)) into found_count, lot, model
   from app.items i join app.products p on p.id=i.product_id
  where i.deliverer_id=p_staff and not i.is_accessory and coalesce(i.memo,'') ~ '着払'
    and length(regexp_replace(upper(normalize(coalesce(p.model_no,''),NFKC)),'[[:space:]_\-‐－ー―−]','','g'))>=4
    and strpos(compact,regexp_replace(upper(normalize(p.model_no,NFKC)),'[[:space:]_\-‐－ー―−]','','g'))>0
    and i.purchased_at between p_spent-60 and p_spent
    and not exists(select 1 from app.invoice_receipts r
      where r.staff_id=p_staff and r.id is distinct from p_receipt and r.category='配送費'
        and r.description ~ ('(^|[^0-9])'||i.lot_seq||'([^0-9]|$)'));
 if found_count=1 then return case when model ~ '[（）、]' then null else format('配送費（%s、%s）',model,lot) end; end if;
 return null;
end $$;
revoke all on function app.shipping_receipt_label(uuid,uuid,date,bigint,text,text[]) from public,anon,authenticated;
