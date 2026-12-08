-- 2026-12-08 ユーザー指示「Amazonが復活したら教えて」
-- Amazon1（account_id='amazon-1'）はアカウント停止中で、注文の読み込みが 403 で失敗し続けている（app.amazon_sale_poll.last_success_at が空）。
-- 読み込みが成功した時（last_success_at に値が入った時）に、管理者へ1回だけ通知する。
-- 通知はダッシュボードの通知一覧と管理者のスマホ通知（record_sale_notice → enqueue_admin_push）。
-- 1回だけ：source_key が固定なので、2回目以降は record_sale_notice が何もしない。
-- 通知に失敗しても、次に成功した時（数分ごと）にもう一度試す。読み込みの処理は止めない。
create or replace function app.notify_amazon1_restored()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if exists (select 1 from app.sale_notices where source_key = 'amazon-account-restored:amazon-1') then
    return new;
  end if;
  begin
    perform app.record_sale_notice(
      'amazon-account-restored:amazon-1',
      null,
      'Amazon1の注文の読み込みが成功しました。アカウントが復活した可能性があります。保留中の相違9件をAmazonで確かめられます。');
  exception when others then
    raise warning 'Amazon1復活の通知に失敗（次の成功時にやり直す）: %', sqlerrm;
  end;
  return new;
end
$function$;

revoke all on function app.notify_amazon1_restored() from public, anon, authenticated;

drop trigger if exists amazon_sale_poll_notify_amazon1_restored on app.amazon_sale_poll;
create trigger amazon_sale_poll_notify_amazon1_restored
  after insert or update of last_success_at on app.amazon_sale_poll
  for each row
  when (new.account_id = 'amazon-1' and new.last_success_at is not null)
  execute function app.notify_amazon1_restored();
