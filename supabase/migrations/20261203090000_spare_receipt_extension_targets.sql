-- 2026-12-03 ユーザー指示：受取評価（予備）のやること（本体が動作不良→ヤフオク販売で、
-- リモコン全ボタン発光◯のため予備に移ったリモコンの購入取引）を、拡張機能の受取評価でも済ませる。
-- 11/30 の変更はアプリのやることに出すだけで、拡張機能の対象一覧・照合は在庫（items）の行しか
-- 見ていなかったため、在庫の行が無い予備のリモコンは毎日の定期実行で対象外になっていた。
--
-- 予備の判定は app.v_spare_receipt_evaluation_tasks（やることに出ている行）だけを使う。
-- やることに出ていない予備・在庫に一致する取引の扱いは変えない。

-- 1) 照合：在庫に一致する行が無く、受取評価（予備）のやることが1件だけある取引は、
--    その予備を「受取評価してよい1件」として返す。
create or replace function app.marketplace_receipt_context(p_marketplace app.marketplace, p_item_id text)
 returns jsonb
 language plpgsql
 set search_path to 'app', 'public'
as $function$
declare
  v_probe jsonb;
  v_items jsonb;
  v_spare jsonb;
  v_group_ok boolean;
  v_source_ready boolean;
  v_representative jsonb;
  v_skus jsonb;
  v_count integer;
  v_unallocated_count integer;
begin
  v_probe=app.marketplace_extension_probe(p_marketplace,p_item_id);

  -- v_spare_receipt_evaluation_tasks は「予備・付属品から割り当てた付属品」以外の在庫がある取引を
  -- 含まない（app.spare_purchase_has_inventory）。予備から別の本体に割り当てたリモコンの在庫行が
  -- 同じ商品IDで残っていても、やることに出ている取引ならこの予備を1件として扱う。
  begin
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',v.spare_id,
      'sku',v.sku,
      'marketplace',v.marketplace,
      'tracking_no',null,
      'inspected_at',v.requested_at,
      'receipt_ready',true,
      'receipt_source','accessory_approved',
      'receipt_report_scope',null,
      'receipt_parent_sku',null,
      'receipt_spare',true
    )),'[]'::jsonb) into v_spare
    from app.v_spare_receipt_evaluation_tasks v
    where btrim(v.marketplace_item_id)=btrim(p_item_id)
      and app.spare_receipt_market(v.marketplace)=app.receipt_purchase_market(p_marketplace);
    if jsonb_array_length(v_spare)=1 then
      return v_probe || jsonb_build_object('inventory_count',coalesce((v_probe->>'count')::int,0),
        'items',v_spare,'count',1,'receipt_spare',true);
    end if;
  end;

  select coalesce(jsonb_agg(e.value || jsonb_build_object(
    'receipt_ready', readiness.source is not null,
    'receipt_source', readiness.source,
    'receipt_report_scope', report.scope,
    'receipt_parent_sku', case when i.is_accessory and p.id is not null and not p.is_accessory then p.sku else null end
  ) order by i.id),'[]'::jsonb) into v_items
  from jsonb_array_elements(v_probe->'items') e(value)
  join app.items i on i.id=(e.value->>'id')::uuid
  left join app.items p on i.is_accessory and p.id=i.parent_item_id
  cross join lateral (
    select case
      when p_marketplace='ヤフオク' and i.is_accessory and i.title ilike '%リモコン%'
        and not p.is_accessory and p.status='動作不良' and p.malfunction_reported_at is not null
        and nullif(btrim(i.marketplace_item_id),'') is not null
        and i.marketplace_item_id is distinct from p.marketplace_item_id
      then app.receipt_fault_report_scope(p.malfunction_comment)
    end as scope
  ) report
  cross join lateral (
    select case
      when report.scope in ('remote','both') then null
      when p_marketplace='ヤフオク' and app.receipt_contact_disposition_ready(i) then 'disposition'
      when i.inspected_at is not null and (report.scope is null or i.inspected_at>p.malfunction_reported_at) then 'own'
      when i.is_accessory and not p.is_accessory
        and p.inspected_at is not null and report.scope is null then 'parent'
      when report.scope='body' and not i.malfunction_reported and i.malfunction_reported_at is null
        and i.title !~ '(作動しない|動作不良|不動|反応しない|故障|破損)' then 'accessory_approved'
      when p_marketplace='ヤフオク' and app.receipt_contact_accessory_approved(i,p) then 'accessory_approved'
    end as source
  ) readiness;

  if p_marketplace='ヤフオク' and exists (
    with matching_items as materialized (
      select i as inventory_item
      from jsonb_array_elements(v_items) e(value)
      join app.items i on i.id=(e.value->>'id')::uuid
    )
    select 1 from matching_items
    where app.receipt_bundle_is_waiting(inventory_item)
  ) then
    -- Older extensions use the timestamps as a fallback eligibility signal.
    select jsonb_agg((e.value - 'inspected_at') ||
      jsonb_build_object('receipt_ready',false,'receipt_source',null) order by e.ordinality)
      into v_items from jsonb_array_elements(v_items) with ordinality e(value,ordinality);
    return v_probe || jsonb_build_object('items',v_items,'receipt_bundle_waiting',true);
  end if;

  v_count=jsonb_array_length(v_items);
  if p_marketplace='ヤフオク' and v_count between 2 and 40 then
    with members as (
      select e.value,i.is_accessory,
        coalesce((e.value->>'receipt_ready')::boolean,false) as ready,
        i.is_accessory and i.parent_item_id is not null and exists(
          select 1 from app.spare_accessories s
          where s.marketplace_item_id=p_item_id and s.marketplace='ヤフオク'
          and (s.used_for_item_id=i.parent_item_id or exists(
            select 1 from app.spare_shipping_tasks t
            where t.spare_id=s.id and t.accessory_item_id=i.id and t.item_id=i.parent_item_id
          ))
        ) as allocated
      from jsonb_array_elements(v_items) e(value)
      join app.items i on i.id=(e.value->>'id')::uuid
    )
    select bool_and(ready or allocated),
      bool_or(ready and not allocated),
      jsonb_agg(value->>'sku' order by value->>'sku'),
      count(*) filter (where not allocated),
      (select value from members where not allocated order by is_accessory,value->>'id' limit 1)
      into v_group_ok,v_source_ready,v_skus,v_unallocated_count,v_representative
    from members;

    -- A single unallocated row identifies the transaction source even if
    -- inspection/cleaning is incomplete. Readiness is still enforced by the
    -- extension's eligibility check before any rating can be sent.
    if v_unallocated_count=1 and v_representative is not null then
      return v_probe || jsonb_build_object(
        'inventory_count',v_count,'count',1,
        'items',jsonb_build_array(v_representative),
        'receipt_group_size',v_count,
        'receipt_group_skus',v_skus,
        'receipt_group_basis','same_yahoo_purchase_verified_source_and_allocation'
      );
    end if;

    if v_group_ok and v_source_ready and v_representative is not null then
      return v_probe || jsonb_build_object(
        'inventory_count',v_count,'count',1,
        'items',jsonb_build_array(v_representative),
        'receipt_group_size',v_count,
        'receipt_group_skus',v_skus,
        'receipt_group_basis','same_yahoo_purchase_verified_source_and_allocation'
      );
    end if;
  end if;
  return v_probe || jsonb_build_object('items',v_items);
end
$function$;

-- 2) ヤフオクの受け取り連絡の対象一覧に、受取評価（予備）のやることも加える。
create or replace function app.extension_receipt_targets(p_marketplace app.marketplace)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
begin
  if auth.uid() is null or not app.is_admin() then
    raise exception '管理者認証が必要です' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(x.target order by x.requested_at)
    from (
      select jsonb_build_object(
          'item_id', btrim(v.marketplace_item_id),
          'account', i.purchase_account_id,
          'purchased_at', i.purchased_at
        ) as target, v.requested_at
        from app.v_receipt_evaluation_tasks v
        join app.items i on i.id = v.item_id
       where app.receipt_purchase_market(v.marketplace) = app.receipt_purchase_market(p_marketplace)
         and nullif(btrim(v.marketplace_item_id), '') is not null
      union all
      select jsonb_build_object(
          'item_id', btrim(v.marketplace_item_id),
          'account', s.purchase_account_id,
          'purchased_at', s.purchased_at,
          'spare', true
        ), v.requested_at
        from app.v_spare_receipt_evaluation_tasks v
        join app.spare_accessories s on s.id = v.spare_id
       where app.spare_receipt_market(v.marketplace) = app.receipt_purchase_market(p_marketplace)
         and nullif(btrim(v.marketplace_item_id), '') is not null
    ) x
  ), '[]'::jsonb);
end
$function$;

-- 3) 拡張機能が「サイトで受取評価済み」を見たときに呼ぶ完了処理で、予備のやることも済みにできるようにする。
create or replace function app.complete_receipt_evaluation_task(p_item_id uuid)
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
 if auth.uid() is null or not app.is_admin() or not exists(select 1 from app.staff where id=app.current_staff_id() and is_active) then
  raise exception '管理者のみ操作できます' using errcode='42501';
 end if;
 if not exists(select 1 from app.items i where i.id=p_item_id)
    and exists(select 1 from app.v_spare_receipt_evaluation_tasks v where v.spare_id=p_item_id) then
  insert into app.spare_receipt_evaluation_completions(spare_id, completed_by)
  values (p_item_id, app.current_staff_id())
  on conflict (spare_id) do nothing;
  return;
 end if;
 if exists(select 1 from app.items i where i.id=p_item_id and app.receipt_item_is_spare_accessory(i))
    and not exists (
      select 1 from app.receipt_evaluation_tasks t
      where t.item_id=p_item_id and t.marketplace_evaluation_verified_at is not null
    ) then
  raise exception '予備・付属品から割り当てた付属品は受取評価の対象外です' using errcode='22023';
 end if;
 if exists(select 1 from app.items i where i.id=p_item_id and app.receipt_bundle_is_waiting(i)) then
  raise exception '同梱の本体がすべて検品・清掃完了するまで受取評価を保留します' using errcode='22023';
 end if;
 if not exists(select 1 from app.receipt_evaluation_tasks where item_id=p_item_id) then
  raise exception '受取評価のやることがありません' using errcode='22023';
 end if;
 update app.receipt_evaluation_tasks t
 set completed_at=coalesce(t.completed_at,clock_timestamp()),completed_by=coalesce(t.completed_by,app.current_staff_id())
 from app.items i,app.items target
 where i.id=t.item_id and target.id=p_item_id
 and (i.id=target.id or (nullif(btrim(target.marketplace_item_id),'') is not null
   and i.marketplace_item_id=target.marketplace_item_id
   and app.receipt_purchase_market(i.marketplace)=app.receipt_purchase_market(target.marketplace)));
end $function$;


-- 4) ヤフオクの「まとめて取引」は代表の1件で受け取り連絡をすると全部済むが、アプリは代表の商品IDだけを
--    済み（marketplace_extension_receipts の succeeded）にしていたため、残りの商品の受取評価のやることが
--    残り続け、翌日以降の巡回でも「同梱取引の受け取り連絡を保留」になっていた（例：2026-11-30 の
--    h1253073784,q1253074221,t1253083306）。拡張機能が記録する「まとめて取引商品ID: …」の全商品を済みにする。
create or replace function app.complete_receipt_group_members()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_ids text[];
  v_staff uuid;
begin
  if new.state is distinct from 'succeeded' or (tg_op = 'UPDATE' and old.state = 'succeeded') then
    return new;
  end if;
  select array_agg(distinct btrim(x)) into v_ids
    from regexp_split_to_table(substring(coalesce(new.details, '') from 'まとめて取引商品ID: ([A-Za-z0-9,]+)'), ',') x
   where btrim(x) ~ '^[A-Za-z0-9]{6,40}$';
  if v_ids is null or coalesce(array_length(v_ids, 1), 0) < 2 or not (new.marketplace_item_id = any(v_ids)) then
    return new;
  end if;
  select p.staff_id into v_staff from app.profiles p where p.user_id = new.reserved_by;
  update app.receipt_evaluation_tasks t
     set completed_at = clock_timestamp(),
         completed_by = coalesce(t.completed_by, v_staff)
    from app.items i
   where i.id = t.item_id
     and t.completed_at is null
     and btrim(i.marketplace_item_id) = any(v_ids)
     and app.receipt_purchase_market(i.marketplace) = new.marketplace;
  insert into app.spare_receipt_evaluation_completions(spare_id, completed_by)
  select s.id, v_staff
    from app.spare_accessories s
   where btrim(s.marketplace_item_id) = any(v_ids)
     and app.spare_receipt_market(s.marketplace) = new.marketplace
  on conflict (spare_id) do nothing;
  return new;
end
$function$;
revoke all on function app.complete_receipt_group_members() from public, anon, authenticated;

drop trigger if exists marketplace_extension_receipts_complete_group on app.marketplace_extension_receipts;
create trigger marketplace_extension_receipts_complete_group
  after insert or update of state on app.marketplace_extension_receipts
  for each row execute function app.complete_receipt_group_members();

-- 既に済んでいるまとめて取引の残りを済みにする（今回の不具合で残っていた分）。
update app.receipt_evaluation_tasks t
   set completed_at = clock_timestamp(),
       completed_by = coalesce(t.completed_by, (select p.staff_id from app.profiles p where p.user_id = r.reserved_by))
  from app.marketplace_extension_receipts r
  cross join lateral (
    select array_agg(distinct btrim(x)) as ids
      from regexp_split_to_table(substring(coalesce(r.details, '') from 'まとめて取引商品ID: ([A-Za-z0-9,]+)'), ',') x
     where btrim(x) ~ '^[A-Za-z0-9]{6,40}$'
  ) g, app.items i
 where r.state = 'succeeded'
   and g.ids is not null and array_length(g.ids, 1) >= 2 and r.marketplace_item_id = any(g.ids)
   and i.id = t.item_id
   and t.completed_at is null
   and btrim(i.marketplace_item_id) = any(g.ids)
   and app.receipt_purchase_market(i.marketplace) = r.marketplace;

notify pgrst, 'reload schema';
