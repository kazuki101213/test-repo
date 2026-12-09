-- 2026-12-09 2560・2571（NKJ033）：Amazon2で出品制限（18503）があり出品が有効にならないまま納品プランに入り、
-- 商品ラベルの段階で止まった。最新の出品受付がAmazonで確認できていない（verified 以外）商品は、納品プランに入れない。
-- 受付が無い商品（セラーセントラルで出品したものなど）と、前にAmazonへ納品したことのある商品は今までどおり。
create or replace function app.create_fba_inbound_draft(p_user uuid, p_items uuid[])
 returns uuid
 language plpgsql
 set search_path to ''
as $function$
declare
 v_actor app.staff; v_staff app.staff; v_item app.items;
 v_account text; v_channel text; v_plan uuid; v_count integer:=0;
 v_receipt record; v_reason text; v_blocked text[]:='{}';
begin
 select s.* into v_actor from app.profiles p join app.staff s on s.id=p.staff_id
 where p.user_id=p_user and s.is_active;
 if not found then raise exception '利用権限がありません。' using errcode='42501'; end if;
 if coalesce(cardinality(p_items),0) not between 1 and 100
 or cardinality(p_items)<>(select count(distinct a) from unnest(p_items) a)
 then raise exception '納品商品は1〜100点を選んでください。' using errcode='22023'; end if;
 for v_item in select i.* from app.items i where i.id=any(p_items) order by i.id for update loop
   v_count:=v_count+1;
   v_channel:=case when v_item.sales_channel::text in ('FBA','FBA1') then 'FBA1'
                   when v_item.sales_channel::text='FBA2' then 'FBA2' end;
   if v_channel is null or v_item.status::text<>'商品登録前'
     or v_item.deliverer_id is null or (v_actor.role::text<>'admin' and v_actor.id<>v_item.deliverer_id)
     or (coalesce(v_item.is_accessory,false) and v_item.sku !~* '^\d+c+[-_]')
     or nullif(v_item.sku,'') is null or coalesce(btrim(v_item.asin::text),'') !~ '^[A-Z0-9]{10}$'
     or v_item.condition is null then
      raise exception '担当者・販売先・状態・ASIN・コンディションを確認し、在庫で選び直してください。' using errcode='22023';
   end if;
   select s.state, s.note into v_receipt from app.amazon_listing_submissions s
    where s.item_id=v_item.id
    order by s.created_at desc, s.request_id limit 1;
   -- 送信時に断られた受付は「Amazonの商品登録にエラーがあります。コード：理由」の形でメモに残るので、前置きを外して見る。
   if found then
     v_reason:=regexp_replace(coalesce(v_receipt.note,''),'^(Amazonの商品登録にエラーがあります。|Amazonが出品内容を受け付けませんでした。|Amazonが出品を受け付けませんでした。)','');
   end if;
   if found and v_receipt.state<>'verified' and not exists(
     select 1 from app.fba_inbound_items prior join app.fba_inbound_plans previous on previous.id=prior.plan_id
     where prior.item_id=v_item.id and previous.amazon_id is not null) then
     v_blocked:=v_blocked||(split_part(v_item.sku,'-',1)||case
       -- 理由として出すのは、Amazonが断った理由（「コード：理由」）だけ。照合用のメモは出さない。
       when v_reason ~ '^[A-Za-z0-9_.-]{1,80}(：|$)'
       then '（'||left(v_reason,120)||'）' else '' end);
   end if;
   if v_plan is null then
     select s.* into v_staff from app.staff s where s.id=v_item.deliverer_id and s.is_active;
     if not found then raise exception '納品担当者を確認してください。' using errcode='22023'; end if;
     v_account:=v_channel;
     insert into app.fba_inbound_plans(account,staff_id,name,created_by)
     values(v_account,v_staff.id,left(v_staff.name,24)||to_char(now() at time zone 'Asia/Tokyo','YYYY/FMMM/FMDD'),p_user)
     returning id into v_plan;
   elsif v_account<>v_channel or v_staff.id<>v_item.deliverer_id then
     raise exception '販売先・納品担当者ごとに分けて登録してください。' using errcode='22023';
   end if;
   insert into app.fba_inbound_items(plan_id,item_id,sku,asin,title,condition,sales_channel)
   values(v_plan,v_item.id,coalesce(
   (select s.sku from app.amazon_listing_submissions s
    where s.item_id=v_item.id and s.asin=btrim(v_item.asin::text) and s.item_condition=v_item.condition::text
     and s.account_id=case when v_account='FBA2' then 'amazon-2' else 'amazon-1' end
     and s.sales_channel::text in (v_account,case when v_account='FBA1' then 'FBA' else v_account end)
     and (s.state='verified' or (s.state='accepted' and s.submission_id is not null))
     and app.inventory_sku_matches(v_item.id,v_item.sku,s.sku)
    order by s.created_at desc,s.request_id limit 1),
   (select prior.sku from app.fba_inbound_items prior join app.fba_inbound_plans previous on previous.id=prior.plan_id
    where prior.item_id=v_item.id and previous.account=v_account and previous.amazon_id is not null
     and prior.asin=btrim(v_item.asin::text) and prior.condition=v_item.condition::text
     and app.inventory_sku_matches(v_item.id,v_item.sku,prior.sku)
    order by previous.created_at desc,previous.id limit 1),
   v_item.sku),btrim(v_item.asin::text),coalesce(nullif(v_item.title,''),v_item.sku),v_item.condition::text,v_item.sales_channel);
 end loop;
 if v_count<>cardinality(p_items) then raise exception '商品を確認できません。' using errcode='22023'; end if;
 if cardinality(v_blocked)>0 then
   raise exception 'Amazonで出品を確認できていない商品があります：%。出品画面で登録結果を確認するか、納品から外してください。',
     array_to_string(v_blocked,'、') using errcode='22023';
 end if;
 return v_plan;
exception when unique_violation then
 raise exception '別の納品に登録済みの商品があります。納品履歴を確認してください。' using errcode='23505';
end $function$;
