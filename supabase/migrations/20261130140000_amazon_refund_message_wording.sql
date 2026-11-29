-- 2026-11-30 ユーザー指示：「Amazon返金金額」→「Amazon返金額」。返金を反映したときのメッセージだけを変える（処理は同じ）。
CREATE OR REPLACE FUNCTION app.apply_amazon_refund(p_account text, p_transaction text, p_sku text, p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 txn app.amazon_payment_transactions%rowtype;
 kind text;
 amount_value bigint;
 target app.items%rowtype;
 prior app.amazon_refund_matches%rowtype;
 delta bigint;
 root_serial text;
 matching_refunds integer;
begin
 if not exists(select 1 from app.profiles p join app.staff s on s.id=p.staff_id where p.user_id=p_actor and s.role='admin' and s.is_active) then raise exception 'Administrator required'; end if;
 select * into txn from app.amazon_payment_transactions where account_key=p_account and marketplace_id='A1VC38T7YXB528' and transaction_id=p_transaction;
 if not found or txn.status not in ('RELEASED','支払い実行済み') then return jsonb_build_object('status','review','reason','支払い実行済みのAmazon取引が見つかりません。'); end if;
 kind:=case when lower(coalesce(txn.transaction_type,'')) in ('inventory reimbursement','inventoryreimbursement','fba inventory reimbursement','fbainventoryreimbursement','fba_inventory_reimbursement','在庫の払い戻し','在庫払い戻し') then 'inventory'
            when lower(coalesce(txn.transaction_type,'')) in ('refund','返金') then 'amazon_refund' else null end;
 if kind is null then return jsonb_build_object('status','review','reason','対象外の取引種類です。'); end if;
 if (select count(*) from jsonb_array_elements(txn.item_breakdowns) e where e->>'sku'=p_sku)<>1 then return jsonb_build_object('status','review','reason','SKUを取引内で一意に特定できません。'); end if;
 select case when kind='inventory' then abs((e->>'amount')::numeric)::bigint else (e->>'amount')::numeric::bigint end into amount_value
 from jsonb_array_elements(txn.item_breakdowns) e where e->>'sku'=p_sku and e->>'currency'='JPY' and e->>'amount' ~ '^-?[0-9]+(\.0+)?$';
 if amount_value is null then return jsonb_build_object('status','review','reason','SKU別の返金額が円の整数として確認できません。'); end if;
 if kind='inventory' and amount_value<0 then return jsonb_build_object('status','review','reason','在庫の払い戻し金額が負数のため確認が必要です。'); end if;
 root_serial:=(regexp_match(p_sku,'^([0-9]+)'))[1];
 if root_serial is null then return jsonb_build_object('status','review','reason','Amazon SKUから通番号を読み取れません。'); end if;
 select count(*) into matching_refunds
 from app.amazon_payment_transactions t
 where t.account_key=p_account and t.marketplace_id=txn.marketplace_id
   and lower(coalesce(t.transaction_type,'')) in ('refund','返金')
   and t.status in ('RELEASED','支払い実行済み')
   and (t.posted_at,t.transaction_id)<=(txn.posted_at,txn.transaction_id)
   and exists (select 1 from jsonb_array_elements(t.item_breakdowns) e where e->>'sku'=p_sku and e->>'currency'='JPY' and e->>'amount' ~ '^-?[0-9]+(\.0+)?$');
 if matching_refunds>1 then
   select * into target from app.items i where not i.is_accessory and (regexp_match(i.sku,'^([0-9]+)'))[1]=root_serial
   order by length(coalesce((regexp_match(app.product_serial(i.sku,i.lot_seq),'^[0-9]+([a-z]*)$'))[1],'')),app.product_serial(i.sku,i.lot_seq),i.sku
   offset matching_refunds-1 limit 1;
   if not found then return jsonb_build_object('status','review','reason','同じSKUの返品回数に対応する本体行がありません。SKU順の在庫を確認してください。'); end if;
 else
   select * into target from app.items where lower(sku)=lower(p_sku) and not is_accessory;
   if not found then
     select count(*) into matching_refunds from app.items i where not i.is_accessory and (regexp_match(i.sku,'^([0-9]+)'))[1]=root_serial;
     if matching_refunds<>1 then return jsonb_build_object('status','review','reason','対応する在庫行を一意に特定できません。'); end if;
     select * into target from app.items i where not i.is_accessory and (regexp_match(i.sku,'^([0-9]+)'))[1]=root_serial;
   end if;
 end if;
 if app.amazon_channel_account_key(target.sales_channel) is not null and app.amazon_channel_account_key(target.sales_channel)<>p_account then
   return jsonb_build_object('status','review','reason','販売先のAmazonアカウントと取引が一致しません。'); end if;
 select * into prior from app.amazon_refund_matches where account_key=p_account and marketplace_id=txn.marketplace_id and transaction_id=p_transaction and sku=p_sku;
 if prior.amount is not null and prior.item_id<>target.id then return jsonb_build_object('status','review','reason','以前の反映先と今回のSKU順割当が異なるため、自動で移し替えません。管理者の確認が必要です。'); end if;
 delta:=amount_value-coalesce(prior.amount,0);
 if delta<>0 then
   if kind='inventory' then update app.items set inventory_refund_amount=greatest(inventory_refund_amount+delta,0) where id=target.id;
   else update app.items set amazon_refund_amount=amazon_refund_amount+delta where id=target.id;
   end if;
 end if;
 insert into app.amazon_refund_matches(account_key,marketplace_id,transaction_id,sku,item_id,refund_kind,amount,applied_by)
 values(p_account,txn.marketplace_id,p_transaction,p_sku,target.id,kind,amount_value,p_actor)
 on conflict(account_key,marketplace_id,transaction_id,sku) do update set item_id=excluded.item_id,refund_kind=excluded.refund_kind,amount=excluded.amount,applied_by=excluded.applied_by,applied_at=now();
 return jsonb_build_object('status',case when prior.amount is null then 'applied' when delta=0 then 'unchanged' else 'applied' end,'reason',case when kind='inventory' then '在庫の払い戻しを反映しました。' else 'Amazon返金額を反映しました。' end,'amount',amount_value,'sku',p_sku,'item_id',target.id);
end $function$;
