-- 2026-11-30 ユーザー指示：動作不良の報告から「ヤフオクで販売」に回した商品も、受取評価をする。
-- 受取評価のやることは「検品完了」の記録でだけ作られていたため、動作不良の報告から進んだ本体と、
-- 別に買った付属品には一度も作られず、拡張機能（ヤフオクはアプリのやることだけが対象）も評価しなかった。
-- ・本体を「ヤフオクで販売」に決めた時点で、本体（と別購入の付属品）の受取評価のやることを作る。
--   評価済みの購入は、一覧（v_receipt_evaluation_tasks）の既存の条件で出ない。
-- ・本体と一緒に届いて予備に移したリモコンは、届いていることが確かなので、予備の受取評価をすぐ出す
--   （これまでは予備に移した時刻から3日後）。元の本体が予備に移す前に検品済みのときだけ。
-- ・今まで漏れていた分（ヤフオクで販売に決めた本体で、やることが無いもの）にも作る。

create or replace function app.enqueue_malfunction_yahoo_receipt_task()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if new.workflow_decision = 'yahoo'
     and old.workflow_decision is distinct from 'yahoo'
     and not new.is_accessory
     and new.malfunction_reported_at is not null
     and new.marketplace in ('メルカリ','ヤフオク','ヤフフリ','PayPayフリマ','ラクマ') then
    insert into app.receipt_evaluation_tasks(item_id, requested_at)
    values (new.id, clock_timestamp())
    on conflict (item_id) do nothing;
    perform app.enqueue_accessory_receipt_tasks(new.id, clock_timestamp());
  end if;
  return new;
end
$function$;

drop trigger if exists items_malfunction_yahoo_receipt_task on app.items;
create trigger items_malfunction_yahoo_receipt_task
  after update of workflow_decision on app.items
  for each row execute function app.enqueue_malfunction_yahoo_receipt_task();

-- 予備の元になった本体（source_sku の通番号）が、予備に移す前に検品済みなら、その予備は届いている。
create or replace function app.spare_arrived_with_body(p_source_sku text, p_created_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select p_source_sku is not null and exists (
    select 1 from app.items b
     where b.lot_seq = substring(p_source_sku from '^([0-9]+)')::integer
       and not b.is_accessory
       and app.product_serial(b.sku, b.lot_seq) = upper(substring(p_source_sku from '^([0-9]+[a-zA-Z]*)'))
       and b.inspected_at is not null
       and b.inspected_at <= p_created_at)
$function$;
revoke all on function app.spare_arrived_with_body(text, timestamptz) from public, anon;
grant execute on function app.spare_arrived_with_body(text, timestamptz) to authenticated, service_role;

create or replace view app.v_spare_receipt_evaluation_tasks with (security_invoker = true) as
with spares as (
  select s.id, s.created_at, s.source_sku, s.title, s.model_no, s.asin, s.marketplace,
         btrim(s.marketplace_item_id) as marketplace_item_id,
         app.spare_receipt_market(s.marketplace) as market,
         case when app.spare_arrived_with_body(s.source_sku, s.created_at) then s.created_at
              else coalesce(s.tracking_recorded_at + interval '3 days',
                            (s.purchased_at::timestamp at time zone 'Asia/Tokyo') + interval '10 days') end as due_at
    from app.spare_accessories s
   where s.marketplace in ('メルカリ', 'ヤフオク', 'ヤフフリ', 'PayPayフリマ', 'ラクマ')
     and nullif(btrim(s.marketplace_item_id), '') is not null
), open_purchases as (
  select sp.*,
         row_number() over (partition by sp.market, sp.marketplace_item_id order by (sp.source_sku is null), sp.created_at, sp.id) as purchase_rank
    from spares sp
   where sp.due_at <= now()
     and not app.purchase_receipt_evaluated(sp.market, sp.marketplace_item_id)
     and not app.spare_purchase_has_inventory(sp.market, sp.marketplace_item_id)
)
select 'spare:' || o.id::text as id,
       o.id as spare_id,
       null::uuid as item_id,
       o.due_at as requested_at,
       coalesce(o.source_sku, '') as sku,
       substring(o.source_sku from '^([0-9]+)')::integer as lot_seq,
       o.title,
       o.model_no,
       o.asin,
       o.marketplace,
       o.marketplace_item_id,
       null::text as marketplace_url,
       true as is_accessory,
       'spare'::text as kind,
       app.spare_purchase_account_label(o.id) as purchase_account_label
  from open_purchases o
 where o.purchase_rank = 1;
revoke all on app.v_spare_receipt_evaluation_tasks from public, anon;
grant select on app.v_spare_receipt_evaluation_tasks to authenticated;

-- 今まで漏れていた分。評価済みの購入は一覧の条件で出ない。
insert into app.receipt_evaluation_tasks(item_id, requested_at)
select i.id, clock_timestamp()
  from app.items i
 where i.workflow_decision = 'yahoo'
   and not i.is_accessory
   and i.malfunction_reported_at is not null
   and i.marketplace in ('メルカリ','ヤフオク','ヤフフリ','PayPayフリマ','ラクマ')
   and not exists (select 1 from app.receipt_evaluation_tasks t where t.item_id = i.id)
on conflict (item_id) do nothing;

do $$
declare r record;
begin
  for r in select i.id from app.items i
            where i.workflow_decision = 'yahoo' and not i.is_accessory and i.malfunction_reported_at is not null loop
    perform app.enqueue_accessory_receipt_tasks(r.id, clock_timestamp());
  end loop;
end $$;
