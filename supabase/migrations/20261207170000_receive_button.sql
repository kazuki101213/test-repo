-- 2026-12-07 ユーザー指示：受取前 → 検品中 は、追跡番号の登録ではなく、納品担当者が「受取」ボタンを押したときに進める。
-- 押したときに、仕入れ先（メルカリ・ヤフオク）の取引メッセージへ「受取評価が少し遅れます」の文を送る（フリマ取引サポートが送信）。
-- 切り替えは app.workflow_flags の receive_button（false にすると従来どおり追跡番号で検品中へ進む）。

alter table app.items add column if not exists received_at timestamptz;
comment on column app.items.received_at is '納品担当者が「受取」を押した日時（受取前→検品中）。';

alter table app.supplier_operations add column if not exists purpose text;
alter table app.supplier_operations drop constraint if exists supplier_operations_purpose_check;
alter table app.supplier_operations add constraint supplier_operations_purpose_check check (purpose is null or purpose='receipt');
-- 同じ取引への受取メッセージは1通だけ（同時に受取が押されても二重に予約しない。失敗したものは数えない）
create unique index if not exists supplier_operations_one_receipt_per_trade
  on app.supplier_operations(marketplace, external_id) where purpose='receipt' and status<>'failed';

create table if not exists app.workflow_flags(key text primary key, enabled boolean not null, updated_at timestamptz not null default now());
alter table app.workflow_flags enable row level security;
revoke all on app.workflow_flags from anon, authenticated;
insert into app.workflow_flags(key,enabled) values('receive_button',true) on conflict(key) do nothing;

create or replace function app.receive_button_enabled() returns boolean
language sql stable security definer set search_path to 'pg_catalog','app'
as $$ select coalesce((select enabled from app.workflow_flags where key='receive_button'),false) $$;

-- 既存の関数本体に差分だけを当てる。対象の文字列が見つからなければ止める（黙って変えない）。
create or replace function pg_temp.patch_function(p_sig regprocedure, p_from text, p_to text, p_all boolean default false)
returns void language plpgsql as $$
declare src text:=pg_get_functiondef(p_sig); n int;
begin
  n:=(length(src)-length(replace(src,p_from,'')))/greatest(length(p_from),1);
  if n=0 then raise exception 'patch target not found in %: %', p_sig, left(p_from,80); end if;
  if n>1 and not p_all then raise exception 'patch target not unique in %: %', p_sig, left(p_from,80); end if;
  execute replace(src,p_from,p_to);
end $$;

-- 1) 状態の決まり
select pg_temp.patch_function('app.items_sync_status()'::regprocedure,
$x$and new.product_registered_at is not null) then
     new.status:='受取前';return new;$x$,
$x$and new.product_registered_at is not null) then
     -- 検品中以降から付属品待ちで戻した本体は、届いていたものとして受取済みにする（解除で検品中へ戻れるように）
     if tg_op='UPDATE' and pg_trigger_depth()>1 and old.status in ('検品中','商品登録前','出品中') then
       new.received_at:=coalesce(new.received_at,old.received_at,clock_timestamp());
     end if;
     new.status:='受取前';return new;$x$);

select pg_temp.patch_function('app.items_sync_status()'::regprocedure,
$x$and nullif(btrim(new.tracking_no),'') is null then raise exception '検品中にするには$x$,
$x$and nullif(btrim(new.tracking_no),'') is null and new.received_at is null then raise exception '検品中にするには$x$);

select pg_temp.patch_function('app.items_sync_status()'::regprocedure,
$x$     new.inspected_at:=null;new.product_registered_at:=null;
     return new;
   elsif new.status='商品登録前' then$x$,
$x$     new.inspected_at:=null;new.product_registered_at:=null;
     if new.marketplace not in ('Amazon返品','動作品Amazon返品') then new.received_at:=coalesce(new.received_at,clock_timestamp());end if;
     return new;
   elsif new.status='商品登録前' then$x$);

select pg_temp.patch_function('app.items_sync_status()'::regprocedure,
$x$   elsif new.status='受取前' and pg_trigger_depth()=1 then
     new.inspected_at:=null;new.product_registered_at:=null;return new;$x$,
$x$   elsif new.status='受取前' and pg_trigger_depth()=1 then
     new.inspected_at:=null;new.product_registered_at:=null;new.received_at:=null;return new;$x$);

select pg_temp.patch_function('app.items_sync_status()'::regprocedure,
$x$ elsif nullif(btrim(new.tracking_no),'') is not null
   and not (tg_op='UPDATE' and pg_trigger_depth()=1 and old.status='受取前'
     and new.tracking_no is not distinct from old.tracking_no) then new.status:='検品中';$x$,
$x$ elsif (nullif(btrim(new.tracking_no),'') is not null or new.received_at is not null)
   -- 受取済み、受取ボタンを使わない設定、またはすでに受取前を過ぎていた商品だけが検品中へ進む
   and (new.received_at is not null or not app.receive_button_enabled()
     or (tg_op='UPDATE' and old.status<>'受取前'))
   and not (new.received_at is null and tg_op='UPDATE' and pg_trigger_depth()=1 and old.status='受取前'
     and new.tracking_no is not distinct from old.tracking_no) then new.status:='検品中';$x$);

drop trigger if exists items_sync_status on app.items;
create trigger items_sync_status before insert or update of status, tracking_no, received_at, marketplace, sales_channel, product_registered_at, inspected_at, cleaned_at, photo_uploaded_at, packed_on, shipped_on, listed_on, amazon_returned_on, sold_on, returned_on, malfunction_reported, malfunction_resolved_at, return_request_completed_at
  on app.items for each row execute function app.items_sync_status();

-- 2) 受取の取引メッセージは、ほかの操作を止めない
select pg_temp.patch_function('app.perform_inventory_action(uuid,text,app.item_status,text,uuid)'::regprocedure,
$x$exists(select 1 from app.supplier_operations where item_id=i.id and status in ('running','uncertain'))$x$,
$x$exists(select 1 from app.supplier_operations where item_id=i.id and status in ('running','uncertain') and purpose is distinct from 'receipt')$x$);
select pg_temp.patch_function('app.queue_supplier_operation(uuid,text,text,text,uuid)'::regprocedure,
$x$exists(select 1 from app.supplier_operations where item_id=i.id and status in ('queued','running','uncertain'))$x$,
$x$exists(select 1 from app.supplier_operations where item_id=i.id and status in ('queued','running','uncertain') and purpose is distinct from 'receipt')$x$);
select pg_temp.patch_function('app.complete_delivery_work(uuid,date)'::regprocedure,
$x$exists(select 1 from app.supplier_operations where item_id=i.id and status in ('queued','running','uncertain'))$x$,
$x$exists(select 1 from app.supplier_operations where item_id=i.id and status in ('queued','running','uncertain') and purpose is distinct from 'receipt')$x$);
select pg_temp.patch_function('app.complete_delivery_compensation(uuid,uuid)'::regprocedure,
$x$exists(select 1 from app.supplier_operations where item_id=i.id and status in ('queued','running','uncertain'))$x$,
$x$exists(select 1 from app.supplier_operations where item_id=i.id and status in ('queued','running','uncertain') and purpose is distinct from 'receipt')$x$);

create or replace function app.supplier_operation_is_current(q app.supplier_operations, i app.items)
returns boolean language sql stable set search_path to 'pg_catalog','app'
as $$
  select i.sold_on is null and i.marketplace_item_id=q.external_id and i.marketplace::text=q.marketplace
    and case when q.purpose='receipt' then i.status not in ('受取前','返品処理') and i.returned_on is null
      else i.supplier_contact_requested_at=q.contact_requested_at
        and case when q.return_tracking_no is null then i.status='動作不良'
          else i.status='返品処理' and i.return_tracking_no=q.return_tracking_no end end
$$;

-- 3) 受取の取引メッセージの予約（本体と、結び付いた付属品の取引ごとに1通。同じ取引へは二度送らない）
create or replace function app.queue_supplier_receipt_message(p_item_id uuid)
returns integer language plpgsql security definer set search_path to 'pg_catalog','app'
as $$
declare
  r record; account_label text; destination text; queued integer:=0;
  body text:='この度はお取引いただき、ありがとうございます。'||chr(10)||
    '商品を受け取りました。'||chr(10)||
    '仕事の都合で外出が多く、受取評価が少し遅れてしまうかもしれません。'||chr(10)||
    'ご迷惑をおかけして申し訳ございませんが、よろしくお願いいたします。';
begin
  for r in
    select distinct on (i.marketplace, i.marketplace_item_id) i.*
    from app.items i
    where (i.id=p_item_id or (i.parent_item_id=p_item_id and i.is_accessory
             and not app.is_standalone_accessory_serial(i.sku,i.lot_seq)))
      and i.marketplace in ('ヤフオク','メルカリ') and nullif(btrim(i.marketplace_item_id),'') is not null
      and i.sold_on is null and i.returned_on is null
    order by i.marketplace, i.marketplace_item_id, (i.id=p_item_id) desc, i.created_at
  loop
    account_label:=coalesce(app.imported_purchase_account(r.marketplace::text,r.marketplace_item_id,r.source_purchase_draft_id),
      app.marketplace_account_label(r.purchase_account_id));
    destination:=case account_label when 'ヤフオク1' then 'auctions-1' when 'ヤフオク2' then 'auctions-2'
      when 'メルカリ1' then 'mercari-1' when 'メルカリ2' then 'mercari-2' end;
    -- 購入アカウントが分からない取引には送らない（受取は止めない）
    continue when destination is null or app.marketplace_account_family(destination) is distinct from r.marketplace::text;
    continue when exists(select 1 from app.supplier_operations q where q.purpose='receipt'
      and q.marketplace=r.marketplace::text and q.external_id=r.marketplace_item_id and q.status<>'failed');
    insert into app.supplier_operations(id,item_id,actor_id,account_id,marketplace,external_id,contact_requested_at,kind,body,purpose)
    values(gen_random_uuid(),r.id,app.current_staff_id(),destination,r.marketplace::text,r.marketplace_item_id,clock_timestamp(),'send',body,'receipt')
    on conflict (marketplace, external_id) where purpose='receipt' and status<>'failed' do nothing;
    if found then queued:=queued+1; end if;
  end loop;
  return queued;
end $$;
revoke all on function app.queue_supplier_receipt_message(uuid) from public, anon, authenticated;

-- 4) 「受取」操作
select pg_temp.patch_function('app.perform_inventory_action(uuid,text,app.item_status,text,uuid)'::regprocedure,
$x$ case p_action
 when 'return_request_complete' then$x$,
$x$ case p_action
 when 'receive' then
  if i.status<>'受取前' or i.marketplace in ('Amazon返品','動作品Amazon返品') then raise exception '受取前の商品ではありません';end if;
  target:='検品中';
  update app.items set received_at=clock_timestamp(),status=target where id=i.id;
  if (select status from app.items where id=i.id)<>'検品中' then
    raise exception '付属品の追跡番号が未登録のため、検品中に進めません。付属品の追跡番号を入れてから受取を押してください' using errcode='22023';
  end if;
  -- 結び付いた付属品も受取済みにして、本体の状態にそろえる
  update app.items a set received_at=coalesce(a.received_at,clock_timestamp())
  where a.parent_item_id=i.id and a.is_accessory and not app.is_standalone_accessory_serial(a.sku,a.lot_seq)
    and a.sold_on is null and a.returned_on is null;
  perform app.queue_supplier_receipt_message(i.id);
 when 'return_request_complete' then$x$);
