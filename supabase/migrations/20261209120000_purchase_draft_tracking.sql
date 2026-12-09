-- 2026-12-09 ユーザー指示「仕入れリストに入ってるやつも、追跡番号を読み取るようにして。入れ忘れとかあるから」：
-- 在庫に入る前（仕入れリストのまま）の商品も、フリマ取引サポートの追跡番号の巡回（1・7・13・19時）で番号を読み、仕入れリストに記録する。
-- 在庫・予備に登録するときは、記録した番号をそのまま引き継ぐ。
-- 対象：仕入れリストで未登録（state='draft'）、購入から1か月以内、商品IDあり、同じ商品IDの在庫がまだ無いもの。

alter table app.marketplace_purchase_drafts
  add column if not exists tracking_no text,
  add column if not exists tracking_recorded_at timestamptz;

comment on column app.marketplace_purchase_drafts.tracking_no is
  '2026-12-09：仕入れリストのうちに追跡番号の巡回で読んだ番号。在庫・予備に登録するとき引き継ぐ';

-- 追跡番号の巡回の対象：在庫（items）に加えて、仕入れリストの未登録の商品（drafts）も返す。
create or replace function app.marketplace_tracking_candidates(p_marketplace app.marketplace)
 returns jsonb
 language plpgsql
 set search_path to 'app', 'public'
as $function$
declare result jsonb; drafts jsonb; today date:=(now() at time zone 'Asia/Tokyo')::date; cutoff date:=(today-interval '1 month')::date;
begin
 if not(current_user in ('postgres','service_role') or (auth.uid() is not null and app.is_admin())) then raise exception '管理者認証が必要です'; end if;
 if p_marketplace not in ('メルカリ','ヤフオク','ヤフフリ','PayPayフリマ','ラクマ') then raise exception '対象サイトが不正です'; end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'sku',i.sku,'model_no',p.model_no,'itemId',i.marketplace_item_id,'purchasedAt',i.purchased_at) order by i.purchased_at desc,i.sku),'[]'::jsonb) into result
 from app.items i left join app.products p on p.id=i.product_id
 where (i.marketplace=p_marketplace or (p_marketplace in ('ヤフフリ','PayPayフリマ') and i.marketplace in ('ヤフフリ','PayPayフリマ')))
 and i.purchased_at between cutoff and today and nullif(trim(i.tracking_no),'') is null;
 -- 仕入れリストは、同じ商品IDの行（まとめ買いを分けた行）を1件にまとめて返す。
 select coalesce(jsonb_agg(jsonb_build_object('itemId',x.item_id,'accountLabel',x.account_label,'purchasedAt',x.purchased_at,'title',x.title) order by x.purchased_at desc,x.item_id),'[]'::jsonb) into drafts
 from (
  select d.marketplace_item_id item_id,d.account_label,max(d.purchased_at) purchased_at,min(d.title) title
  from app.marketplace_purchase_drafts d
  where (d.marketplace=p_marketplace::text or (p_marketplace in ('ヤフフリ','PayPayフリマ') and d.marketplace in ('ヤフフリ','PayPayフリマ')))
   and d.state='draft' and d.registered_item_id is null and d.registered_spare_id is null
   and nullif(trim(d.marketplace_item_id),'') is not null
   and d.purchased_at between cutoff and today
   and nullif(trim(d.tracking_no),'') is null
   and not exists(select 1 from app.items i where (i.marketplace::text=d.marketplace or (d.marketplace in ('ヤフフリ','PayPayフリマ') and i.marketplace::text in ('ヤフフリ','PayPayフリマ'))) and i.marketplace_item_id=d.marketplace_item_id)
  group by d.marketplace_item_id,d.account_label
 ) x;
 return jsonb_build_object('day',today,'cutoff',cutoff,'items',result,'drafts',drafts);
end $function$;

-- 巡回が読んだ追跡番号を仕入れリストに記録する。空欄の行だけ書く（手で直した番号・在庫に登録済みの行は変えない）。
create or replace function app.record_purchase_draft_tracking(p_marketplace text, p_account_label text, p_marketplace_item_id text, p_tracking_no text)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare v_item text:=nullif(btrim(p_marketplace_item_id),''); v_no text:=regexp_replace(coalesce(p_tracking_no,''),'[[:space:]－-]','','g'); updated integer;
begin
 if not(current_user in ('postgres','service_role') or (auth.uid() is not null and app.is_admin())) then raise exception '管理者認証が必要です'; end if;
 if p_marketplace not in ('メルカリ','ヤフオク','ヤフフリ','PayPayフリマ','ラクマ') then raise exception '対象サイトが不正です'; end if;
 if v_item is null then raise exception '商品IDが空です'; end if;
 if v_no !~ '^[0-9A-Za-z]{8,30}$' then raise exception '追跡番号の形が不正です'; end if;
 if exists(select 1 from app.items i where (i.marketplace::text=p_marketplace or (p_marketplace in ('ヤフフリ','PayPayフリマ') and i.marketplace::text in ('ヤフフリ','PayPayフリマ'))) and i.marketplace_item_id=v_item) then
  return jsonb_build_object('result','skipped','reason','在庫に登録済み');
 end if;
 update app.marketplace_purchase_drafts d set tracking_no=v_no,tracking_recorded_at=now()
 where (d.marketplace=p_marketplace or (p_marketplace in ('ヤフフリ','PayPayフリマ') and d.marketplace in ('ヤフフリ','PayPayフリマ')))
  and d.account_label=p_account_label and d.marketplace_item_id=v_item
  and d.state='draft' and d.registered_item_id is null and d.registered_spare_id is null
  and nullif(btrim(d.tracking_no),'') is null;
 get diagnostics updated = row_count;
 return jsonb_build_object('result',case when updated>0 then 'updated' else 'skipped' end,'updated_count',updated,'tracking_no',v_no);
end $function$;

revoke all on function app.marketplace_tracking_candidates(app.marketplace) from public,anon;
grant execute on function app.marketplace_tracking_candidates(app.marketplace) to authenticated;
revoke all on function app.record_purchase_draft_tracking(text,text,text,text) from public,anon;
grant execute on function app.record_purchase_draft_tracking(text,text,text,text) to authenticated;

-- 仕入れリストから在庫に登録するとき、在庫の追跡番号が空なら仕入れリストの番号を入れる。
-- 名前は items_aa_… にして、状態を決める items_sync_status などより先に動かす（番号ありの状態で判定される）。
create or replace function app.copy_purchase_draft_tracking_on_insert()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
 if new.source_purchase_draft_id is not null and nullif(btrim(new.tracking_no),'') is null then
  select nullif(btrim(d.tracking_no),'') into new.tracking_no from app.marketplace_purchase_drafts d where d.id=new.source_purchase_draft_id;
 end if;
 return new;
end $function$;

drop trigger if exists items_aa_copy_purchase_draft_tracking on app.items;
create trigger items_aa_copy_purchase_draft_tracking before insert on app.items
 for each row execute function app.copy_purchase_draft_tracking_on_insert();

-- 予備に登録するときも、入力が空なら仕入れリストの番号を引き継ぐ（本文は本番の定義のまま、tracking_no の所だけ変更）。
create or replace function app.register_purchase_draft_spare(p_draft_id uuid, p_input jsonb)
 returns uuid
 language plpgsql
 set search_path to ''
as $function$
declare d app.marketplace_purchase_drafts%rowtype; spare_id uuid; owner_id uuid; owner_label text; item_title text; price bigint; purchase_date date; maker text;
begin
  if auth.uid() is null or not app.is_admin() then raise exception '管理者のみ登録できます' using errcode='42501'; end if;
  select * into d from app.marketplace_purchase_drafts where id=p_draft_id for update;
  if not found then raise exception '仕入れリストの商品が見つかりません' using errcode='22023'; end if;
  if d.state='registered' and d.registered_spare_id is not null then return d.registered_spare_id; end if;
  if d.state<>'draft' or d.registered_item_id is not null then raise exception 'この商品は既に処理されています。一覧を更新してください' using errcode='22023'; end if;
  if p_input is null or jsonb_typeof(p_input)<>'object' then raise exception '登録情報を確認してください' using errcode='22023'; end if;
  owner_id:=nullif(p_input->>'owner_staff_id','')::uuid;
  select name into owner_label from app.staff where id=owner_id and is_active;
  if owner_label is null then raise exception '保管担当者を選択してください' using errcode='22023'; end if;
  item_title:=nullif(btrim(p_input->>'title'),'');
  if item_title is null or length(item_title)>500 then raise exception '品名を入力してください' using errcode='22023'; end if;
  if coalesce(p_input->>'cost_amount','') !~ '^[0-9]{1,10}$' then raise exception '仕入金額は0円以上の整数にしてください' using errcode='22023'; end if;
  price:=(p_input->>'cost_amount')::bigint;
  if coalesce(p_input->>'purchased_at','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception '購入日を入力してください' using errcode='22023'; end if;
  purchase_date:=(p_input->>'purchased_at')::date;
  maker:=nullif(btrim(p_input->>'manufacturer'),'');
  if length(maker)>200 then raise exception 'メーカーは200文字以内にしてください' using errcode='22023'; end if;
  if exists(select 1 from app.spare_accessories s where s.marketplace=d.marketplace and s.marketplace_item_id=d.marketplace_item_id)
    or exists(select 1 from app.items i where i.source_purchase_draft_id=d.id or (i.marketplace::text=d.marketplace and i.marketplace_item_id=d.marketplace_item_id))
    then raise exception 'この商品は既に在庫または予備に登録されています。登録先を確認してください' using errcode='22023'; end if;
  insert into app.spare_accessories(owner_staff_id,owner_name,purchaser_id,purchased_at,title,manufacturer,model_no,asin,cost_amount,marketplace,marketplace_item_id,tracking_no,usage_note)
  values(owner_id,owner_label,nullif(p_input->>'purchaser_id','')::uuid,purchase_date,item_title,maker,case when p_input ? 'model_no' then nullif(btrim(p_input->>'model_no'),'') else d.model_no end,case when p_input ? 'asin' then nullif(upper(btrim(p_input->>'asin')),'') else d.asin end,price,d.marketplace,d.marketplace_item_id,coalesce(nullif(btrim(p_input->>'tracking_no'),''),nullif(btrim(d.tracking_no),'')),null) returning id into spare_id;
  update app.marketplace_purchase_drafts set state='registered',registered_spare_id=spare_id where id=d.id;
  return spare_id;
end $function$;
