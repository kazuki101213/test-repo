-- 2026-12-04 ユーザー指示：請求書の立替で、区分が配送費のものの名前は「配送費（通番号、型番）」。
-- なっていなければ、領収書の自動照合（Geminiが写真を読む Edge関数 invoice-receipt-ai-check）が自動でそろえる。
-- 分からないものはそのまま残し、照合で要確認（NG）にする。
-- 名前の決め方（上から順に、通番号と型番が1組に決まったところで決める）：
-- 1) 名前に通番号（4桁）が書いてあれば、その人が納品担当の本体の型番を付ける。
--    型番の一部（BDZ-ZW1500 の 1500）・金額（1320円、¥1320、入力した金額と同じ数字）・ハイフンなどでつながった数字は通番号とみなさない。
-- 2) Geminiが領収書の写真から読んだ番号（伝票番号・お問い合わせ番号・注文番号）が、その人が納品担当の本体の
--    追跡番号（tracking_no）か商品ID・注文番号（marketplace_item_id）と同じなら、その品物にする（着払いのメモがなくてもよい）。
-- 3) 型番だけなら、その人が納品担当で「着払い」とメモのある本体のうち、その型番のものが1つだけならその通番号にする
--    （ほかの配送費で使った通番号は除く）。
-- どれも仕入日が支払日の90日前〜3日後の品物だけ（3は60日前〜当日）。型番に全角のかっこがあれば決めない（名前の形が崩れるため）。
-- 一般の利用者は app.delivery_invoices を直接更新できない（update 権限なし）ので、app.shipping_label_refresh で作り直しを止められるのは下の関数だけ。
create function app.shipping_receipt_label(p_staff uuid, p_receipt uuid, p_spent date, p_amount bigint, p_text text, p_numbers text[] default '{}')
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
  if found_count=1 then return case when model ~ '[（）]' then null else format('配送費（%s、%s）',lot,model) end; end if;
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
  if found_count=1 then return case when model ~ '[（）]' then null else format('配送費（%s、%s）',lot,model) end; end if;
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
 if found_count=1 then return case when model ~ '[（）]' then null else format('配送費（%s、%s）',lot,model) end; end if;
 return null;
end $$;
revoke all on function app.shipping_receipt_label(uuid,uuid,date,bigint,text,text[]) from public,anon,authenticated;

-- 照合（Edge関数・service_role）が呼ぶ。決まった名前に直し、請求書の控えの立替明細（snapshot.receipt_lines）も同じ名前にする。
-- 承認時の照合（check_invoice_receipts_on_approval）は「控えの明細＝今の明細」を見るので、控えも直さないと承認できなくなる。
-- 控えを直すとき、請求書の作り直し（fill_delivery_invoice・管理者の編集の反映・立替の足し込み）は動かさない
-- （納品の明細・金額・版を変えないため。版が変わらないので管理者への通知も出ない）。この取引の中だけ app.shipping_label_refresh=on にして止める。
-- 承認済みの月は何もしない。提出し直し待ち（控えと今の明細が違う）の請求書は、明細の名前だけ直し、控えはそのまま（今までどおり再提出が必要）。
-- p_items: [{"id":領収書のid,"numbers":[写真から読んだ番号]}]。戻り値: [{"id","old","new"}]（直したものだけ）。
create function app.apply_shipping_receipt_labels(p_staff uuid, p_month date, p_items jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare item jsonb; stored app.invoice_receipts; label text; done jsonb:='[]'; inv app.delivery_invoices; in_sync boolean;
begin
 if p_staff is null or p_month is null or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items)>100 then
  raise exception '入力を確認してください';
 end if;
 perform pg_advisory_xact_lock(hashtextextended(p_staff::text||p_month::text,0));
 select * into inv from app.delivery_invoices where staff_id=p_staff and billing_month=p_month for update;
 if inv.id is not null and exists(select 1 from app.delivery_invoice_approvals where invoice_id=inv.id) then return done; end if;
 in_sync:=inv.id is not null and coalesce(inv.snapshot->'receipt_lines','[]'::jsonb) is not distinct from app.invoice_receipt_lines(p_staff,p_month);
 for item in select value from jsonb_array_elements(p_items) loop
  if jsonb_typeof(item) is distinct from 'object' or coalesce(item->>'id','') !~ '^[0-9a-fA-F-]{36}$' then continue; end if;
  select * into stored from app.invoice_receipts
   where id=(item->>'id')::uuid and staff_id=p_staff and billing_month=p_month and category='配送費' and include_in_invoice for update;
  if not found then continue; end if;
  label:=app.shipping_receipt_label(stored.staff_id,stored.id,stored.spent_on,stored.amount,stored.description,
   array(select x from jsonb_array_elements_text(case when jsonb_typeof(item->'numbers')='array' then item->'numbers' else '[]' end) x limit 10));
  if label is null or label=stored.description then continue; end if;
  update app.invoice_receipts set description=label where id=stored.id;
  done:=done||jsonb_build_array(jsonb_build_object('id',stored.id,'old',stored.description,'new',label));
 end loop;
 if jsonb_array_length(done)>0 and in_sync then
  perform set_config('app.shipping_label_refresh','on',true);
  update app.delivery_invoices set snapshot=jsonb_set(snapshot,'{receipt_lines}',app.invoice_receipt_lines(p_staff,p_month)) where id=inv.id;
  perform set_config('app.shipping_label_refresh','off',true);
 end if;
 return done;
end $$;
revoke all on function app.apply_shipping_receipt_labels(uuid,date,jsonb) from public,anon,authenticated;
grant execute on function app.apply_shipping_receipt_labels(uuid,date,jsonb) to service_role;

-- 上の控えの直しのときだけ、請求書の作り直しの3つのトリガーを動かさない（ほかの更新は今までどおり）。
drop trigger fill_delivery_invoice on app.delivery_invoices;
create trigger fill_delivery_invoice before insert or update on app.delivery_invoices for each row
 when (current_setting('app.shipping_label_refresh',true) is distinct from 'on') execute function app.fill_delivery_invoice();
drop trigger y_apply_invoice_review_content on app.delivery_invoices;
create trigger y_apply_invoice_review_content before update on app.delivery_invoices for each row
 when (current_setting('app.shipping_label_refresh',true) is distinct from 'on') execute function app.apply_invoice_review_content();
drop trigger z_fill_invoice_receipt_lines on app.delivery_invoices;
create trigger z_fill_invoice_receipt_lines before insert or update on app.delivery_invoices for each row
 when (current_setting('app.shipping_label_refresh',true) is distinct from 'on') execute function app.fill_invoice_receipt_lines();

notify pgrst, 'reload schema';
