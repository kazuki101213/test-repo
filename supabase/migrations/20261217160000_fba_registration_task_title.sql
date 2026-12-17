-- 2026-12-17 ユーザー指示：FBAの商品は、管理者が写真を承認したら「商品登録お願いします。」、
-- 商品登録が済んだら「FBA納品お願いします。」と出す（今までは写真承認から納品プランの準備完了までずっと「FBA納品お願いします。」で、
-- 商品登録が済んだかやることリストから分からなかった。納品者からの要望）。
-- 商品登録済み＝(1) アプリから送った最新の出品受付が verified（Amazonで確認済み。今も10分おきに確認している）、または
--               (2) セラーセントラルで直接出品した商品を、10分おきにAmazonでSKUの出品を確かめて見つかった（amazon_external_listing_checks）。
-- 納品プランが準備完了になったら消えるのは今までどおり。経過日数（追跡番号の登録から）も変えない。FBA以外の題名も変えない。

create table if not exists app.amazon_external_listing_checks (
  item_id uuid primary key references app.items(id) on delete cascade,
  sku text not null,
  checked_at timestamptz not null default now(),
  found_at timestamptz,
  note text
);
comment on table app.amazon_external_listing_checks is 'アプリから商品登録していないFBA商品を、AmazonでSKUの出品があるか10分おきに確かめた結果（2026-12-17）。書き込みは定期処理（サービスロール）だけ。';
alter table app.amazon_external_listing_checks enable row level security;
revoke all on app.amazon_external_listing_checks from anon, authenticated;
create policy amazon_external_listing_checks_admin_read on app.amazon_external_listing_checks
  for select to authenticated using (app.is_admin());
grant select on app.amazon_external_listing_checks to authenticated;

create or replace function app.fba_listing_registered(p_item_id uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (
    select 1 from app.items i
    where i.id = p_item_id and (
      (select s.state from app.amazon_listing_submissions s
        where s.item_id = i.id order by s.created_at desc, s.request_id desc limit 1) = 'verified'
      or exists (select 1 from app.amazon_external_listing_checks c
        where c.item_id = i.id and c.found_at is not null and c.sku = i.sku)
    )
  )
$$;
revoke all on function app.fba_listing_registered(uuid) from public, anon;
grant execute on function app.fba_listing_registered(uuid) to authenticated, service_role;

create or replace function app.delivery_listing_request_title_for_item(p_item_id uuid, p_channel app.sales_channel)
returns text language sql stable set search_path to '' as $$
  select case
    when app.sales_channel_family(p_channel) = 'FBA' and p_item_id is not null then
      case when app.fba_listing_registered(p_item_id) then 'FBA納品お願いします。' else '商品登録お願いします。' end
    else app.delivery_listing_request_title(p_channel)
  end
$$;
revoke all on function app.delivery_listing_request_title_for_item(uuid, app.sales_channel) from public, anon;
grant execute on function app.delivery_listing_request_title_for_item(uuid, app.sales_channel) to authenticated, service_role;

create or replace view app.v_delivery_work_tasks
with (security_invoker = true, security_barrier = true)
as
 WITH notices AS MATERIALIZED (
         SELECT n.id, n.item_id, n.kind, n.created_at, n.sku, n.lot_seq, n.marketplace_item_id, n.marketplace, n.marketplace_url,
            n.expires_at, n.reason,
            t.recorded_at AS tracking_recorded_at,
            app.delivery_listing_request_title_for_item(i.id, i.sales_channel) AS listing_request_title
           FROM ((app.v_delivery_notice_tasks n
             LEFT JOIN app.items i ON (((i.id = n.item_id) AND (n.kind = 'photo_approved'::text))))
             LEFT JOIN app.item_tracking_recordings t ON ((t.item_id = n.item_id)))
          WHERE ((n.kind <> 'photo_approved'::text) OR (NOT workload_private.delivery_fba_confirmed(n.item_id)))
        ), candidates AS (
         SELECT i.id, i.sku, i.lot_seq, i.marketplace_item_id, i.marketplace, i.marketplace_url, i.created_at,
            t.recorded_at, i.status, i.inspected_at, i.malfunction_reported_at, i.listed_on,
            app.sales_channel_family(i.sales_channel) AS channel
           FROM (app.items i
             LEFT JOIN app.item_tracking_recordings t ON ((t.item_id = i.id)))
          WHERE ((( SELECT auth.uid() AS uid) IS NOT NULL) AND (EXISTS ( SELECT 1
                   FROM app.staff s
                  WHERE ((s.id = ( SELECT app.current_staff_id() AS current_staff_id)) AND s.is_active))) AND (( SELECT app.is_admin() AS is_admin) OR (i.deliverer_id = ( SELECT app.current_staff_id() AS current_staff_id))) AND (i.deliverer_id IS NOT NULL) AND ((NOT i.is_accessory) OR app.is_standalone_accessory_serial(i.sku, i.lot_seq)) AND (i.status = ANY (ARRAY['受取前'::app.item_status, '検品中'::app.item_status, '商品登録前'::app.item_status])) AND (i.sold_on IS NULL) AND (NULLIF(btrim(i.tracking_no), ''::text) IS NOT NULL))
        )
 SELECT notices.id, notices.item_id, notices.kind, notices.created_at, notices.sku, notices.lot_seq,
    notices.marketplace_item_id, notices.marketplace, notices.marketplace_url, notices.expires_at, notices.reason,
    notices.tracking_recorded_at, notices.listing_request_title
   FROM notices
UNION ALL
 SELECT ('inspection:'::text || (i.id)::text) AS id, i.id AS item_id, 'inspection'::text AS kind,
    COALESCE(i.recorded_at, i.created_at) AS created_at, i.sku, i.lot_seq, i.marketplace_item_id, i.marketplace, i.marketplace_url,
    NULL::timestamp with time zone AS expires_at, NULL::text AS reason, i.recorded_at AS tracking_recorded_at,
    NULL::text AS listing_request_title
   FROM candidates i
  WHERE ((i.status = ANY (ARRAY['受取前'::app.item_status, '検品中'::app.item_status])) AND (i.inspected_at IS NULL) AND (i.malfunction_reported_at IS NULL))
UNION ALL
 SELECT ('listing_due:'::text || (i.id)::text) AS id, i.id AS item_id, 'listing_due'::text AS kind,
    i.recorded_at AS created_at, i.sku, i.lot_seq, i.marketplace_item_id, i.marketplace, i.marketplace_url,
    NULL::timestamp with time zone AS expires_at, NULL::text AS reason, i.recorded_at AS tracking_recorded_at,
    app.delivery_listing_request_title_for_item(i.id, i.channel) AS listing_request_title
   FROM candidates i
  WHERE ((i.recorded_at IS NOT NULL) AND (i.listed_on IS NULL) AND (i.channel = ANY (ARRAY['FBA'::app.sales_channel, '自己発送'::app.sales_channel, 'メルカリ'::app.sales_channel, 'ヤフオク'::app.sales_channel, 'ヤフフリ'::app.sales_channel])) AND (NOT (EXISTS ( SELECT 1
           FROM notices n
          WHERE (n.item_id = i.id)))) AND ((i.channel <> 'FBA'::app.sales_channel) OR (NOT workload_private.delivery_fba_confirmed(i.id))) AND (NOT ((i.status = ANY (ARRAY['受取前'::app.item_status, '検品中'::app.item_status])) AND (i.inspected_at IS NULL) AND (i.malfunction_reported_at IS NULL))));

-- 写真承認のプッシュ通知の文面も同じ題名にする（FBAで未登録なら「商品登録お願いします。」）。
create or replace function app.claim_delivery_push_with_listing_title()
 returns setof jsonb language plpgsql security definer set search_path to '' as $function$
declare
  claimed record;
  details jsonb;
begin
  for claimed in select * from app.claim_delivery_push() loop
    details := '{}'::jsonb;
    if claimed.kind='photo' then
      select jsonb_build_object('listing_request_title',app.delivery_listing_request_title_for_item(item.id,item.sales_channel))
      into details from app.items item where item.id=claimed.item_id;
    elsif claimed.kind='reply' and exists (
      select 1
      from app.delivery_push_deliveries delivery
      join app.delivery_push_events event on event.id=delivery.event_id
      join app.item_comments message on message.item_id=event.item_id and message.created_at=event.event_at
      where delivery.id=claimed.delivery_id and message.task_kind='仕入先確認'
    ) then
      details := jsonb_build_object('reply_task_kind','仕入先確認');
    end if;
    return next to_jsonb(claimed) || coalesce(details,'{}'::jsonb);
  end loop;
end;
$function$;

-- 10分おき：アプリから登録していない（受付が無い・最新の受付が失敗・3日以上確認できていない）FBA・商品登録前の商品を、
-- 1回に最大10件（AmazonのAPIの回数制限に余裕を持たせる）、前回から9分以上たったものだけAmazonで確かめる。見つかった商品は以後確かめない。
select cron.unschedule('fba-external-listing-check') where exists (select 1 from cron.job where jobname='fba-external-listing-check');
select cron.schedule('fba-external-listing-check', '*/10 * * * *', $job$
  with config as (
    select
      (select decrypted_secret from vault.decrypted_secrets where name = 'delivery_push_project_url') project_url,
      (select decrypted_secret from vault.decrypted_secrets where name = 'amazon_daily_sync_token') token
  ), due as (
    select i.id from app.items i
    left join app.amazon_external_listing_checks c on c.item_id = i.id
    where app.sales_channel_family(i.sales_channel) = 'FBA' and i.status = '商品登録前' and i.sold_on is null
      and i.deliverer_id is not null and nullif(btrim(i.sku), '') is not null
      and ((not i.is_accessory) or app.is_standalone_accessory_serial(i.sku, i.lot_seq))
      and not (c.found_at is not null and c.sku = i.sku)
      and (c.checked_at is null or c.checked_at < now() - interval '9 minutes')
      -- アプリの受付が確認済み、または3日以内で確認中（今の10分おきの照合が見ている）なら、ここでは見ない。
      and not exists (select 1 from (select s.state, s.created_at from app.amazon_listing_submissions s
                     where s.item_id = i.id order by s.created_at desc, s.request_id desc limit 1) latest
          where latest.state = 'verified'
             or (latest.state in ('accepted', 'uncertain', 'submitting') and latest.created_at > now() - interval '3 days'))
    order by c.checked_at nulls first, i.id
    limit 10
  )
  select net.http_post(
    url := rtrim(config.project_url, '/') || '/functions/v1/amazon-listing-submit',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-amazon-cron-token', config.token),
    body := jsonb_build_object('action', 'check-external-listing', 'itemId', due.id),
    timeout_milliseconds := 60000
  )
  from due cross join config
  where config.project_url is not null and config.token is not null;
$job$);
