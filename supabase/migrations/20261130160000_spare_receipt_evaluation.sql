-- 2026-11-30 ユーザー指示：予備の付属品として仕入れたフリマ・ヤフオクの購入も、必ず1回は受取評価する。
-- これまで受取評価のやることは本体の「検品完了」でだけ作られ、予備の購入は一度も出なかった。
-- ・予備の購入（spare_accessories）は、追跡番号が取れてから3日後に「受取評価（予備）」として出す。
--   追跡番号が取れない購入は、購入日から10日後に出す（出ないまま残らないように）。
-- ・同じ購入（サイト＋商品ID）は1回だけ。評価済みの記録（拡張機能の成功、完了したやること、予備の完了）があれば出さない。
-- ・本体の購入から予備に回した付属品（同じ購入の在庫がある）は、本体の受取評価で済むので出さない。
-- ・予備を本体に付けても、付属品の受取評価は今までどおり出さない（予備の購入として1回だけ）。
--   評価済みの予備は、本体の動作確認の「付属品待ち」の判定でも届いたものとして扱う。

alter table app.spare_accessories add column if not exists tracking_recorded_at timestamptz;

create or replace function app.stamp_spare_tracking_recorded_at()
returns trigger
language plpgsql
set search_path to ''
as $function$
begin
  if nullif(btrim(coalesce(new.tracking_no, '')), '') is null then
    new.tracking_recorded_at := null;
  elsif tg_op = 'INSERT' then
    new.tracking_recorded_at := coalesce(new.tracking_recorded_at, clock_timestamp());
  elsif nullif(btrim(coalesce(old.tracking_no, '')), '') is null then
    new.tracking_recorded_at := clock_timestamp();
  end if;
  return new;
end
$function$;

drop trigger if exists spare_tracking_recorded_at on app.spare_accessories;
create trigger spare_tracking_recorded_at
  before insert or update of tracking_no on app.spare_accessories
  for each row execute function app.stamp_spare_tracking_recorded_at();

-- 既にある追跡番号は、いつ取れたか分からないので登録日時を使う（たまっている分はすぐ出る）。
update app.spare_accessories
   set tracking_recorded_at = created_at
 where nullif(btrim(tracking_no), '') is not null
   and tracking_recorded_at is null;

create table if not exists app.spare_receipt_evaluation_completions (
  spare_id uuid primary key references app.spare_accessories(id) on delete cascade,
  completed_at timestamptz not null default clock_timestamp(),
  completed_by uuid references app.staff(id) on delete set null
);
alter table app.spare_receipt_evaluation_completions enable row level security;
drop policy if exists spare_receipt_completions_admin_read on app.spare_receipt_evaluation_completions;
create policy spare_receipt_completions_admin_read on app.spare_receipt_evaluation_completions
  for select to authenticated using ((select app.is_admin()));
revoke all on app.spare_receipt_evaluation_completions from public, anon, authenticated;
grant select on app.spare_receipt_evaluation_completions to authenticated;

-- 予備の購入をサイト単位にそろえる（Yahoo!フリマの旧名を同じに扱う）。
create or replace function app.spare_receipt_market(p_marketplace text)
returns text
language sql
immutable
set search_path to ''
as $function$
  select case when p_marketplace in ('ヤフフリ', 'PayPayフリマ') then 'Yahoo!フリマ' else p_marketplace end
$function$;

-- この購入（サイト＋商品ID）の受取評価が済んでいるか。
create or replace function app.purchase_receipt_evaluated(p_market text, p_item_id text)
returns boolean
language sql
stable
set search_path to ''
as $function$
  select exists (
      select 1 from app.marketplace_extension_receipts r
       where r.marketplace = p_market and r.marketplace_item_id = p_item_id and r.state = 'succeeded')
    or exists (
      select 1 from app.receipt_evaluation_tasks t join app.items i on i.id = t.item_id
       where (t.completed_at is not null or t.marketplace_evaluation_verified_at is not null)
         and i.marketplace_item_id = p_item_id
         and app.receipt_purchase_market(i.marketplace) = p_market)
    or exists (
      select 1 from app.spare_receipt_evaluation_completions c join app.spare_accessories s on s.id = c.spare_id
       where btrim(s.marketplace_item_id) = p_item_id
         and app.spare_receipt_market(s.marketplace) = p_market)
$function$;
revoke all on function app.purchase_receipt_evaluated(text, text) from public, anon;
grant execute on function app.purchase_receipt_evaluated(text, text) to authenticated, service_role;

create or replace view app.v_spare_receipt_evaluation_tasks with (security_invoker = true) as
with spares as (
  select s.id, s.created_at, s.source_sku, s.title, s.model_no, s.asin, s.marketplace,
         btrim(s.marketplace_item_id) as marketplace_item_id,
         app.spare_receipt_market(s.marketplace) as market,
         coalesce(s.tracking_recorded_at + interval '3 days',
                  (s.purchased_at::timestamp at time zone 'Asia/Tokyo') + interval '10 days') as due_at
    from app.spare_accessories s
   where s.marketplace in ('メルカリ', 'ヤフオク', 'ヤフフリ', 'PayPayフリマ', 'ラクマ')
     and nullif(btrim(s.marketplace_item_id), '') is not null
), open_purchases as (
  select sp.*,
         row_number() over (partition by sp.market, sp.marketplace_item_id order by (sp.source_sku is null), sp.created_at, sp.id) as purchase_rank
    from spares sp
   where sp.due_at <= now()
     and not app.purchase_receipt_evaluated(sp.market, sp.marketplace_item_id)
     and not exists (
       select 1 from app.items i
        where i.marketplace_item_id = sp.marketplace_item_id
          and app.receipt_purchase_market(i.marketplace) = sp.market
          and not app.receipt_item_is_spare_accessory(i))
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

create or replace function app.complete_spare_receipt_evaluation(p_spare_id uuid)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_item_id text;
  v_market text;
begin
  if auth.uid() is null or not app.is_admin()
     or not exists (select 1 from app.staff where id = app.current_staff_id() and is_active) then
    raise exception '管理者のみ操作できます' using errcode = '42501';
  end if;
  select nullif(btrim(s.marketplace_item_id), ''), app.spare_receipt_market(s.marketplace)
    into v_item_id, v_market
    from app.spare_accessories s
   where s.id = p_spare_id;
  if v_item_id is null then
    raise exception '予備の受取評価のやることがありません' using errcode = '22023';
  end if;
  insert into app.spare_receipt_evaluation_completions(spare_id, completed_by)
  select s.id, app.current_staff_id()
    from app.spare_accessories s
   where btrim(s.marketplace_item_id) = v_item_id
     and app.spare_receipt_market(s.marketplace) = v_market
  on conflict (spare_id) do nothing;
end
$function$;
revoke all on function app.complete_spare_receipt_evaluation(uuid) from public, anon;
grant execute on function app.complete_spare_receipt_evaluation(uuid) to authenticated;

-- 管理アプリの受取評価の一覧に予備の購入を足す。動作確認の「付属品待ち」は評価済みの予備を届いたものとして扱う。
do $migration$
declare
  d text; nd text;
begin
  d := pg_get_functiondef('app.read_resource_snapshot(text,jsonb,jsonb)'::regprocedure);
  nd := replace(d,
$old$when 'receipt_tasks' then source:=$receipt$select to_jsonb(t) d from app.v_receipt_evaluation_tasks t$receipt$;$old$,
$new$when 'receipt_tasks' then source:=$receipt$select to_jsonb(t) d from app.v_receipt_evaluation_tasks t union all select to_jsonb(s) d from app.v_spare_receipt_evaluation_tasks s$receipt$;$new$);
  nd := replace(nd,
$old$              and receipt.state='succeeded'
          )
        )) as unconfirmed$old$,
$new$              and receipt.state='succeeded'
          )
          and not exists (
            select 1 from app.spare_receipt_evaluation_completions done
            join app.spare_accessories spare on spare.id=done.spare_id
            where btrim(spare.marketplace_item_id)=member.marketplace_item_id
              and app.spare_receipt_market(spare.marketplace)=app.receipt_purchase_market(member.marketplace)
          )
        )) as unconfirmed$new$);
  if position('app.v_spare_receipt_evaluation_tasks s' in nd) = 0
     or position('app.spare_receipt_evaluation_completions done' in nd) = 0 then
    raise exception 'read_resource_snapshot の置き換え箇所が見つかりません';
  end if;
  execute nd;
end
$migration$;
