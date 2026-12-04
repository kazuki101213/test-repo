-- 2026-12-04 ユーザー指示：請求書の自動照合で、納品した個数も確かめる。また、着払いのメモがあって納品個数に上がっているのに、
-- 着払いの送料（配送費）が上がっていない品物も確かめる。
-- 領収書の自動照合（Edge関数 invoice-receipt-ai-check・service_role）が呼ぶ。読むだけで、何も書き換えない。
-- 1) 納品の個数：請求書の控えの納品の行の通番号と、今の記録（その担当が納品担当で、その月に梱包した品物。
--    prepare_delivery_invoice と同じ選び方：本体と付属品単体、通番号ごとに1件）の通番号を比べる。
-- 2) 着払いの請求漏れ：今の記録でその月に納品した本体のうち、メモに「着払」があり、その担当の配送費の明細（どの月でも・請求に入れたもの）に
--    その通番号が書かれていないもの。
create function app.invoice_delivery_check(p_staff uuid, p_month date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare inv app.delivery_invoices; invoice_serials text[]; now_serials text[]; cod jsonb; edited boolean; invoice_quantity integer;
begin
 if p_staff is null or p_month is null or extract(day from p_month)<>1 then raise exception '入力を確認してください'; end if;
 select * into inv from app.delivery_invoices where staff_id=p_staff and billing_month=p_month;
 if not found then return jsonb_build_object('invoice',false); end if;
 -- 管理者が行を編集した請求書（review_edited）は行に通番号が残らないので、通番号では比べず数量の合計で比べる
 edited:=coalesce((inv.snapshot->>'review_edited')::boolean,false);
 select coalesce(array_agg(distinct lower(x->>'serial')) filter (where coalesce(x->>'serial','')<>''),'{}'),
        coalesce(sum(case when coalesce(x->>'quantity','') ~ '^[0-9]+$' then (x->>'quantity')::integer else 1 end),0)
   into invoice_serials, invoice_quantity from jsonb_array_elements(coalesce(inv.snapshot->'lines','[]'::jsonb)) x;
 with invoice_items as (
  select distinct on(lower(app.product_serial(sku,lot_seq))) id,lot_seq,memo,is_accessory,product_id,title,packed_on,
   lower(app.product_serial(sku,lot_seq)) as serial_key
  from app.items where deliverer_id=p_staff and packed_on is not null
   and (not is_accessory or app.is_standalone_accessory_serial(sku,lot_seq))
  order by lower(app.product_serial(sku,lot_seq)),packed_on,id
 ), this_month as (
  select * from invoice_items where packed_on>=p_month and packed_on<p_month+interval '1 month'
 )
 select coalesce((select array_agg(serial_key order by serial_key) from this_month),'{}'),
  coalesce((select jsonb_agg(jsonb_build_object('serial',t.serial_key,'lot_seq',t.lot_seq,
      'model',coalesce(nullif(trim(p.model_no),''),t.title)) order by t.lot_seq)
    from this_month t left join app.products p on p.id=t.product_id
    where not t.is_accessory and coalesce(t.memo,'') ~ '着払'
      -- 配送費の明細の名前に、その通番号が「通番号として」書かれているか（型番の一部・金額・ハイフンでつながった数字は除く）
      and not exists(select 1 from app.invoice_receipts r
        cross join lateral regexp_matches(upper(normalize(coalesce(r.description,''),NFKC)),'(?:^|[^0-9A-Z¥￥円\-.,])([0-9]+)(?=[^0-9A-Z¥￥円\-.,]|$)','g') m
        where r.staff_id=p_staff and r.category='配送費' and r.include_in_invoice and ltrim(m[1],'0')=t.lot_seq::text)),'[]'::jsonb)
 into now_serials, cod;
 return jsonb_build_object('invoice',true,
  'approved',exists(select 1 from app.delivery_invoice_approvals a where a.invoice_id=inv.id),
  'review_edited',edited,
  'invoice_count',invoice_quantity,
  'now_count',coalesce(array_length(now_serials,1),0),
  'missing',case when edited then '[]'::jsonb else to_jsonb(array(select unnest(now_serials) except select unnest(invoice_serials) order by 1)) end,
  'extra',case when edited then '[]'::jsonb else to_jsonb(array(select unnest(invoice_serials) except select unnest(now_serials) order by 1)) end,
  'cod_without_shipping',cod);
end $$;
revoke all on function app.invoice_delivery_check(uuid,date) from public,anon,authenticated;
grant execute on function app.invoice_delivery_check(uuid,date) to service_role;

notify pgrst, 'reload schema';
