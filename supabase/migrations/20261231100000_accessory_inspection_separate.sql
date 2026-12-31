-- 2026-12-31 ユーザー指示：本体とリモコン（結び付いた付属品）の動作確認は別々の確認。
-- 「本体が完了したら、なんでリモコンは一覧から消す作りになっちゃってるのかな？」「一緒に出るようにしてよ」
-- これまで：本体の「検品完了」で、付属品も管理アプリの「動作確認」から消えていた（付属品には自分の記録がなかった）。
-- これから：付属品にも自分の「検品完了」を付け、本体と付属品の両方が済むまで、済んだ方も一緒に一覧に残す。
--
-- 付属品の記録は items.inspected_at ではなく専用の列に入れる。
-- inspected_at は受取評価の判定（marketplace_receipt_context、mercari_arrival_candidate など）が見ているので、
-- そこに入れると受取評価の送られ方が変わってしまうため。受取評価の決まりはこの移行では変えない。

alter table app.items add column if not exists accessory_inspected_at timestamptz;
comment on column app.items.accessory_inspected_at is
  '結び付いた付属品そのものの検品完了。本体の検品（inspected_at）と受取評価の判定には使わない';

-- この時刻より前に本体を検品した分は、付属品の記録がないのが当たり前なので、今までどおり本体と一緒に済んだものとする。
create or replace function app.accessory_inspection_started_at() returns timestamptz
language sql immutable parallel safe set search_path to '' as
$$ select '2026-12-31 09:00:00+09'::timestamptz $$;

create or replace function app.accessory_covered_by_old_inspection(
  p_status app.item_status, p_parent_action_at timestamptz, p_parent_work_completed_on date, p_recorded_at timestamptz)
returns boolean language sql stable parallel safe set search_path to '' as $$
  select coalesce(p_parent_action_at < app.accessory_inspection_started_at(), false)
    and (p_recorded_at is null or p_parent_action_at >= p_recorded_at
      or (p_status = '商品登録前'
        and coalesce(p_parent_work_completed_on > (p_recorded_at at time zone 'Asia/Tokyo')::date, false)))
$$;

-- 納品アプリの付属品の行に出す状態：pending＝「検品完了」ボタン、done＝検品済み、null＝何も出さない
create or replace function app.accessory_inspection_state(p_item_id uuid) returns text
language sql stable set search_path to '' as $$
  select case
    when i.sold_on is not null or i.returned_on is not null or i.shipped_on is not null
      or i.status not in ('検品中', '商品登録前', '出品中', '取引中') then null
    when i.accessory_inspected_at is not null then 'done'
    when app.accessory_covered_by_old_inspection(i.status,
      greatest(parent.inspected_at, parent.malfunction_reported_at), parent.packed_on, t.recorded_at) then null
    else 'pending' end
  from app.items i
  join app.items parent on parent.id = i.parent_item_id and not parent.is_accessory
  left join app.item_tracking_recordings t on t.item_id = i.id
  where i.id = p_item_id and i.is_accessory
    and not app.is_standalone_accessory_serial(i.sku, i.lot_seq)
$$;

create or replace function app.set_accessory_inspection(p_item_id uuid, p_done boolean) returns void
language plpgsql security definer set search_path to 'pg_catalog', 'app' as $function$
declare i app.items; actor uuid := app.current_staff_id();
begin
  if auth.uid() is null or actor is null or not exists (select 1 from app.staff where id = actor and is_active) then
    raise exception 'ログインが必要です' using errcode = '42501';
  end if;
  if p_done is null then raise exception '検品完了か取消かを確認してください' using errcode = '22023'; end if;
  select * into i from app.items where id = p_item_id for update;
  if i.id is null or not coalesce(app.is_admin() or i.deliverer_id = actor
      or (app.current_role() = 'purchaser' and i.purchaser_id = actor), false) then
    raise exception 'この商品を操作できません' using errcode = '42501';
  end if;
  if not i.is_accessory or i.parent_item_id is null or app.is_standalone_accessory_serial(i.sku, i.lot_seq) then
    raise exception '本体に結び付いた付属品だけ操作できます' using errcode = '22023';
  end if;
  if i.status = '受取前' then
    raise exception '先に本体の「受取」を押してください' using errcode = '22023';
  end if;
  if i.sold_on is not null or i.returned_on is not null or i.shipped_on is not null
      or i.status not in ('検品中', '商品登録前', '出品中', '取引中') then
    raise exception 'この状態では付属品の検品を変更できません。一覧を再読み込みしてください' using errcode = '22023';
  end if;
  if p_done = (i.accessory_inspected_at is not null) then return; end if;
  update app.items set accessory_inspected_at = case when p_done then clock_timestamp() end where id = i.id;
end $function$;

revoke all on function app.accessory_inspection_started_at() from public, anon;
revoke all on function app.accessory_covered_by_old_inspection(app.item_status, timestamptz, date, timestamptz) from public, anon;
revoke all on function app.accessory_inspection_state(uuid) from public, anon;
revoke all on function app.set_accessory_inspection(uuid, boolean) from public, anon;
grant execute on function app.accessory_inspection_started_at() to authenticated;
grant execute on function app.accessory_covered_by_old_inspection(app.item_status, timestamptz, date, timestamptz) to authenticated;
grant execute on function app.accessory_inspection_state(uuid) to authenticated;
grant execute on function app.set_accessory_inspection(uuid, boolean) to authenticated;

-- 納品アプリの商品の読み取りに、付属品の検品の状態を1列足す（ほかの列はそのまま）。
do $migration$
begin
  if not exists (select 1 from information_schema.columns
      where table_schema = 'app' and table_name = 'v_delivery_tasks' and column_name = 'accessory_inspection') then
    execute 'create or replace view app.v_delivery_tasks with (security_invoker=true) as
      select task.*, case when task.is_accessory then app.accessory_inspection_state(task.id) end as accessory_inspection from ('
      || rtrim(btrim(pg_get_viewdef('app.v_delivery_tasks'::regclass)), ';') || ') task';
  end if;
end $migration$;

-- 管理アプリのやることリスト。出品（listing）と発送（shipping）の決まりは変えていない。
create or replace view app.v_admin_work_deadlines
with (security_invoker = true, security_barrier = true) as
with candidates as (
  select i.id, i.sku, i.lot_seq, i.sales_channel, i.marketplace, i.marketplace_item_id, i.marketplace_url,
    t.recorded_at, i.status, i.inspected_at,
    i.malfunction_reported_at, i.malfunction_resolved_at, greatest(i.inspected_at, i.malfunction_reported_at) as action_at, i.listed_on,
    app.sales_channel_family(i.sales_channel) as channel,
    i.is_accessory and not app.is_standalone_accessory_serial(i.sku, i.lot_seq) as linked_accessory,
    i.accessory_inspected_at,
    parent.id as parent_id,
    greatest(parent.inspected_at, parent.malfunction_reported_at) as parent_action_at,
    parent.packed_on as parent_work_completed_on
  from app.items i
  join app.item_tracking_recordings t on t.item_id = i.id
  left join app.items parent on parent.id = i.parent_item_id and not parent.is_accessory
  where (select auth.uid()) is not null and (select app.is_admin())
    and exists (select 1 from app.staff s where s.id = (select app.current_staff_id()) and s.is_active)
    and i.deliverer_id is not null and i.sold_on is null
    -- 出品中・取引中は、付属品の確認が残ったまま本体だけ先へ進んだ商品のため（発送前まで）
    and (i.status in ('受取前', '検品中', '商品登録前') or (i.status in ('出品中', '取引中') and i.shipped_on is null))
    and nullif(btrim(i.tracking_no), '') is not null
), inspections as (
  select i.*,
    case when i.linked_accessory then coalesce(i.parent_id, i.id) else i.id end as group_id,
    case when i.linked_accessory then
      i.action_at is null and i.accessory_inspected_at is null
      and not app.accessory_covered_by_old_inspection(i.status, i.parent_action_at, i.parent_work_completed_on, i.recorded_at)
      and (i.status in ('受取前', '検品中', '商品登録前')
        or coalesce(i.parent_action_at >= app.accessory_inspection_started_at(), false))
    -- 動作不良を取り消して検品中に戻った本体は、まだ検品していないので「検品済み」にしない
    else i.inspected_at is null and i.status in ('受取前', '検品中')
      and (i.malfunction_reported_at is null or coalesce(i.malfunction_resolved_at >= i.malfunction_reported_at, false)) end as pending
  from candidates i
)
select i.id, i.id as item_id, i.sku, i.lot_seq, i.sales_channel, i.marketplace, i.marketplace_item_id, i.marketplace_url,
  i.recorded_at as created_at, 'listing'::text as kind, i.id as action_item_id, null::boolean as inspection_done
from candidates i
where not i.linked_accessory and i.status in ('受取前', '検品中', '商品登録前')
  and i.recorded_at <= now() - interval '7 days' and i.listed_on is null
  and i.channel in ('メルカリ', 'ヤフオク', '自己発送', 'FBA', 'ヤフフリ')
  and (i.channel <> 'FBA' or not workload_private.delivery_fba_confirmed(i.id))
  and not (i.status in ('受取前', '検品中') and i.action_at is null)
union all
select i.id, i.id, i.sku, i.lot_seq, i.sales_channel, i.marketplace, i.marketplace_item_id, i.marketplace_url,
  i.recorded_at, 'inspection'::text, i.group_id, not i.pending
from inspections i
where (i.pending and i.recorded_at <= now() - interval '3 days')
  -- 本体か付属品のどちらかが残っている間は、済んだ方も「検品済み」として一緒に出す
  or (not i.pending and exists (select 1 from inspections other
    where other.group_id = i.group_id and other.pending and other.recorded_at <= now() - interval '3 days'))
union all
select t.id, i.id, i.sku, i.lot_seq, i.sales_channel, i.marketplace, i.marketplace_item_id, i.marketplace_url,
  t.created_at, 'shipping'::text, i.id, null::boolean
from app.delivery_shipping_tasks t join app.items i on i.id = t.item_id
where (select auth.uid()) is not null and (select app.is_admin())
  and exists (select 1 from app.staff s where s.id = (select app.current_staff_id()) and s.is_active)
  and t.resolved_at is null and t.created_at <= now() - interval '24 hours'
  and i.status in ('取引中', '販売済') and i.shipped_on is null and not app.current_trade_completed(i.id)
  and app.sales_channel_family(i.sales_channel) in ('メルカリ', 'ヤフオク', '自己発送');

-- 「※（本体・付属品の到着確認がそろっていない）」の判定に、付属品の検品完了も「届いた」証拠として足す。
-- あわせて、同じ商品の本体とリモコンの片方だけが隠れないようにする（2590は、本体がヤフオクのストア購入なのでリモコンだけ出ていた）。
-- ストアの商品も動作確認は要る（同日ユーザー：「ストアもさ、確認しないとダメくない？」）ので、ストアを外す条件はやめる。
do $migration$
declare
  d text := pg_get_functiondef('app.read_resource_snapshot(text,jsonb,jsonb)'::regprocedure);
  first_line constant text := 'where t.kind=''inspection''';
  tail text;
  condition text;
  old_text constant text := 'member.inspected_at is null and member.malfunction_reported_at is null';
begin
  if position('member.accessory_inspected_at' in d) > 0 then return; end if;
  if (length(d) - length(replace(d, old_text, ''))) / length(old_text) <> 1 then
    raise exception 'read_resource_snapshot の到着確認の条件が見つかりません';
  end if;
  tail := substr(d, position(first_line in d));
  condition := substr(tail, 1, position('$q$;' in tail) - 1);
  if position(first_line in d) = 0 or position('yahoo_auction_seller_types' in condition) = 0 or length(condition) > 900 then
    raise exception 'read_resource_snapshot の動作確認の条件が見つかりません';
  end if;
  d := replace(d, condition, first_line || E'\n      and (app.receipt_purchase_market(i.marketplace) in (''メルカリ'', ''ヤフオク'', ''Yahoo!フリマ'', ''ラクマ'')\n        or parts.member_count > 1)');
  execute replace(d, old_text, old_text || ' and member.accessory_inspected_at is null');
end $migration$;

notify pgrst, 'reload schema';
