-- 2026-12-24 ユーザー指示：ヤフオク販売指示に「メーカー×ヤフオク(写真転用)」を足す（×だけ）。
-- 仕入れ先の出品写真を転用する。中身の扱いは「×ヤフオク」と同じ：
--   ・リモコンの予備は今までどおり自動で作る（ヤフオクではリモコンを売らないため。付ける時だけ別に指示する）
--   ・Amazonのコンディションは「可」
alter table app.item_comments drop constraint item_comments_task_kind_check;
alter table app.item_comments add constraint item_comments_task_kind_check check (task_kind is null or task_kind = any (array[
  'Amazon販売','仕入先確認',
  'Panasonic◯ヤフオク','Panasonic×ヤフオク','SONY◯ヤフオク','SONY×ヤフオク',
  'SHARP◯ヤフオク','SHARP×ヤフオク','TOSHIBA◯ヤフオク','TOSHIBA×ヤフオク',
  'Panasonic×ヤフオク(写真転用)','SONY×ヤフオク(写真転用)','SHARP×ヤフオク(写真転用)','TOSHIBA×ヤフオク(写真転用)',
  'ヤフオク その他']));

CREATE OR REPLACE FUNCTION app.apply_malfunction_reply()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app'
AS $function$
declare previous_channel app.sales_channel; existing_spare boolean;
begin
 if auth.uid() is null or new.author_id is distinct from app.current_staff_id() then return new;end if;
 if not exists(select 1 from app.items i join app.staff s on s.id=new.author_id where i.id=new.item_id and (i.status='動作不良' or (i.status='Amazon補填申請中' and new.task_kind like '%ヤフオク%')) and i.sold_on is null and (s.role='admin' or (s.role='purchaser' and i.purchaser_id=s.id))) then return new;end if;
 select sales_channel into previous_channel from app.items where id=new.item_id for update;

 if new.task_kind='仕入先確認'
   or (new.task_kind is null and app.is_supplier_return_instruction(new.body)
     and exists (
       select 1 from app.items i join app.staff s on s.id=new.author_id and s.is_active
       where i.id=new.item_id and i.status='動作不良'
         and (i.malfunction_reported_at is null or new.created_at>=i.malfunction_reported_at)
     )) then
  update app.items set supplier_contact_requested_at=coalesce(supplier_contact_requested_at,new.created_at) where id=new.item_id;
 elsif new.task_kind like '%ヤフオク%' then
  if new.task_kind in ('Panasonic◯ヤフオク','Panasonic×ヤフオク','SONY◯ヤフオク','SONY×ヤフオク',
                       'SHARP◯ヤフオク','SHARP×ヤフオク','TOSHIBA◯ヤフオク','TOSHIBA×ヤフオク',
                       'Panasonic×ヤフオク(写真転用)','SONY×ヤフオク(写真転用)','SHARP×ヤフオク(写真転用)','TOSHIBA×ヤフオク(写真転用)')
   and exists(select 1 from app.items body where body.id=new.item_id and not body.is_accessory) then
   select exists(select 1 from app.spare_accessories s join app.items body on body.id=new.item_id
    where lower(app.usage_chain_last(s.usage_note))=lower(app.product_serial(body.sku,body.lot_seq)) and s.title ilike '%リモコン%') into existing_spare;
   -- Transfer before the body update can synchronize the accessory SKU.
   perform app.prepare_yahoo_auction_item(new.item_id);
   -- Preserve the explicit fault report on a newly registered, bundled (zero extra cost) remote.
   if not existing_spare and exists(select 1 from app.items where id=new.item_id
    and malfunction_comment ~ 'リモコン[^。\\n]{0,30}(作動しない|動かない|不動|反応しない)') then
    update app.spare_accessories s set title='リモコン（作動しないとの報告あり）'
    from app.items body where body.id=new.item_id and lower(app.usage_chain_last(s.usage_note))=lower(app.product_serial(body.sku,body.lot_seq))
     and s.source_sku is null and s.cost_amount=0 and s.used_for_item_id is null;
   end if;
  end if;
  update app.items set
   workflow_previous_sales_channel=previous_channel,workflow_decision='yahoo',sales_channel='ヤフオク',
   condition=case when new.task_kind in ('Panasonic×ヤフオク','SONY×ヤフオク','SHARP×ヤフオク','TOSHIBA×ヤフオク',
     'Panasonic×ヤフオク(写真転用)','SONY×ヤフオク(写真転用)','SHARP×ヤフオク(写真転用)','TOSHIBA×ヤフオク(写真転用)') then '可'::app.item_condition
    when new.task_kind in ('Panasonic◯ヤフオク','SONY◯ヤフオク','SHARP◯ヤフオク','TOSHIBA◯ヤフオク') then '良い'::app.item_condition
    else condition end,
   malfunction_resolved_at=clock_timestamp(),malfunction_resolved_by=new.author_id,status='商品登録前'
  where id=new.item_id;
 end if;
 return new;
end $function$;
