-- 2026-12-24: 確認対象から外した「追跡番号記載なし」を、拡張機能の巡回が作り直さないようにする（Claude Code）
-- 経緯：2659本体（ヤフオク1 w1255713961）は出品者が入札を取り消し、届かない品。12/22にユーザー指示で
--   確認タスクを「確認済み」＋「対象外=…」にして外したが、在庫は受取前・追跡番号空のまま残るため、
--   同じ日の巡回で新しい未確認タスクが作られ、2日後（12/24）に「追跡番号が2日以上…」の通知がまた届いた。
-- 決まり：同じサイト・アカウント・商品ID（無ければSKU）の「追跡番号記載なし」タスクが、
--   「確認済み」かつ details に「対象外=」を含んで残っていれば、新しい未確認タスクを作らない（挿入を飛ばす）。
--   外し方：タスクを state='確認済み' にし、details の末尾に「対象外=理由;」を書く。
--   戻し方：その確認済みタスクの details から「対象外=」を消す。

create or replace function app.skip_excluded_tracking_task()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if new.state = '未確認'
     and new.confirmation_status = '追跡番号記載なし'
     and exists (
       select 1
         from app.marketplace_tracking_tasks t
        where t.marketplace = new.marketplace
          and t.account_label = new.account_label
          and coalesce(t.marketplace_item_id, t.sku, '') = coalesce(new.marketplace_item_id, new.sku, '')
          and coalesce(t.marketplace_item_id, t.sku, '') <> ''
          and t.confirmation_status = new.confirmation_status
          and t.state = '確認済み'
          and t.details like '%対象外=%')
  then
    return null;
  end if;
  return new;
end
$function$;

do $mig$
begin
  -- 表は拡張機能側のSQLで作られるので、無い環境（CIの検証用DBなど）では何もしない。
  if to_regclass('app.marketplace_tracking_tasks') is null then
    raise notice 'marketplace_tracking_tasks が無いため飛ばします';
    return;
  end if;
  execute 'drop trigger if exists marketplace_tracking_tasks_skip_excluded on app.marketplace_tracking_tasks';
  execute 'create trigger marketplace_tracking_tasks_skip_excluded
             before insert on app.marketplace_tracking_tasks
             for each row execute function app.skip_excluded_tracking_task()';
end
$mig$;

revoke all on function app.skip_excluded_tracking_task() from public, anon, authenticated;
