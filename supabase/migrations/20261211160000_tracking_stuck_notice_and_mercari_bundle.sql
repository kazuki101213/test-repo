-- 2026-12-11: 追跡番号がアプリに入らないまま気づけなかった件の再発防止（Claude Code、Codexと協議済み）
-- 1) まとめ買いで同じ商品IDの在庫が複数行あるとき、全行に同じ追跡番号を入れる経路を、ヤフオクだけでなくメルカリ1・2にも広げる。
--    安全条件（番号の形式、ロット・購入者・納品担当、本体のみ、同梱メモの一致、既存番号との一致）はヤフオクと同じ。
-- 2) 「追跡番号記載なし」「在庫ID重複」の未確認タスクが初回発生から2日以上続き、対象在庫が全部「受取前」で番号空のとき、
--    管理者に1回だけ通知する（キー tracking-stuck:<タスクID>）。

do $mig$
declare
  d text;
  old_cond constant text := $q$if p_marketplace = 'ヤフオク' and p_confirmation_status is null
      and p_account_label in ('ヤフオク1', 'ヤフオク2')$q$;
  new_cond constant text := $q$if ((p_marketplace = 'ヤフオク' and p_account_label in ('ヤフオク1', 'ヤフオク2'))
        or (p_marketplace = 'メルカリ' and p_account_label in ('メルカリ1', 'メルカリ2')))
      and p_confirmation_status is null$q$;
begin
  -- 拡張機能側のSQLで作られる関数なので、無い環境（CIの検証用DBなど）では何もしない。
  if to_regprocedure('app.reconcile_marketplace_tracking(app.marketplace,text,text,text,text,text)') is null then
    raise notice 'reconcile_marketplace_tracking が無いため飛ばします';
    return;
  end if;
  d := pg_get_functiondef('app.reconcile_marketplace_tracking(app.marketplace,text,text,text,text,text)'::regprocedure);
  if position(new_cond in d) > 0 then
    raise notice 'already applied';
  elsif position(old_cond in d) = 0 then
    raise exception 'reconcile_marketplace_tracking の想定した条件が見つかりません';
  else
    execute replace(d, old_cond, new_cond);
  end if;
end
$mig$;

create or replace function app.notify_tracking_task_stuck()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_items integer;
  v_ok integer;
  v_item uuid;
  v_no text;
  v_reason text;
begin
  if new.state <> '未確認'
     or new.confirmation_status not in ('追跡番号記載なし', '在庫ID重複')
     or new.created_at > now() - interval '2 days' then
    return new;
  end if;

  begin
    -- 対象在庫：SKUがあればSKU、無ければ同じサイトの商品ID。見つからなければ通知しない。
    select count(*),
           count(*) filter (where i.status = '受取前' and nullif(btrim(i.tracking_no), '') is null),
           (array_agg(i.id order by i.lot_seq))[1],
           string_agg(distinct split_part(i.sku, '-', 1), '、')
      into v_items, v_ok, v_item, v_no
      from app.items i
     where case when nullif(btrim(new.sku), '') is not null then i.sku = new.sku
                else nullif(btrim(new.marketplace_item_id), '') is not null
                     and i.marketplace_item_id = new.marketplace_item_id
                     and i.marketplace::text = new.marketplace::text end;

    if v_items = 0 or v_ok <> v_items then
      return new;
    end if;

    v_reason := case new.confirmation_status
      when '追跡番号記載なし' then '取引画面に追跡番号が見つかりません（未発送か、画面から読めていません）'
      else '同じ商品IDの在庫が2行以上あり、どの行に入れるか決められません'
    end;

    perform app.record_sale_notice(
      'tracking-stuck:' || new.id::text,
      v_item,
      left('【' || v_no || '】追跡番号が2日以上アプリに入っていません：' || v_reason, 250));
  exception when others then
    -- 通知に失敗しても、巡回の記録（タスクの更新）は止めない。失敗はログに残す。
    raise warning 'tracking stuck notice skipped (task %): %', new.id, sqlerrm;
  end;
  return new;
end
$function$;

revoke all on function app.notify_tracking_task_stuck() from public, anon, authenticated;

do $trg$
begin
  if to_regclass('app.marketplace_tracking_tasks') is null then
    raise notice 'marketplace_tracking_tasks が無いため通知トリガーを飛ばします';
    return;
  end if;
  execute 'drop trigger if exists marketplace_tracking_tasks_notify_stuck on app.marketplace_tracking_tasks';
  execute $sql$create trigger marketplace_tracking_tasks_notify_stuck
    after insert or update on app.marketplace_tracking_tasks
    for each row
    when (new.state = '未確認' and new.confirmation_status in ('追跡番号記載なし', '在庫ID重複'))
    execute function app.notify_tracking_task_stuck()$sql$;
end
$trg$;

-- 巡回でタスクが更新されない日があっても2日を過ぎたら通知が出るように、毎日10時（日本時間）に見直す。
-- 何も変えない更新（state=state）でトリガーだけを動かす。updated_at は変えない。通知済み（sale_notices にキーがある）ものは触らない。
-- 表が無い環境でも作れるように、本文の検証はしない。
set local check_function_bodies = off;
create or replace function app.sweep_tracking_stuck()
returns integer
language sql
security definer
set search_path to ''
as $function$
  with touched as (
    update app.marketplace_tracking_tasks t
       set state = t.state
     where t.state = '未確認'
       and t.confirmation_status in ('追跡番号記載なし', '在庫ID重複')
       and t.created_at <= now() - interval '2 days'
       and not exists (select 1 from app.sale_notices s where s.source_key = 'tracking-stuck:' || t.id::text)
    returning 1)
  select count(*)::integer from touched;
$function$;

revoke all on function app.sweep_tracking_stuck() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'tracking-stuck-sweep';
select cron.schedule('tracking-stuck-sweep', '0 1 * * *', $$ select app.sweep_tracking_stuck(); $$);
