-- 2026-12-07 ユーザー指示：ヤフオクの発送コードが「落札者の支払い待ち」のとき、
-- 7日たって自動の確認が止まった後も画面が「自動で確認中」のままだった。
-- 画面には最近12件の記録しか渡していないため、最初の確認の時刻が分からない。
-- そこで、今の取引の支払い待ちの状態（最初の確認・期限・自動で確認を続けるか）を DB で決めて渡す。
-- 判定は app.queue_packed_shipping_code の自動のやり直しの条件と同じ（7日の窓・梱包済み・取引中）。読むだけで、何も書き換えない。
create or replace function app.yahoo_shipping_wait_state(p_item_id uuid)
returns jsonb
language sql
stable
set search_path to 'pg_catalog', 'app'
as $function$
  select case when count(p.*) = 0 then null else jsonb_build_object(
    'first_at', min(p.finished_at),
    'last_at', max(p.finished_at),
    'until', min(p.finished_at) + interval '7 days',
    'window_open', (min(p.finished_at) > clock_timestamp() - interval '7 days' or max(p.finished_at) < min(p.finished_at) + interval '7 days'),
    'packed', bool_and(i.packed_on is not null),
    'active', bool_and(i.status = '取引中' and i.packed_on is not null and i.shipped_on is null and i.sold_on is null and i.seller_cancelled_at is null)
      and (min(p.finished_at) > clock_timestamp() - interval '7 days' or max(p.finished_at) < min(p.finished_at) + interval '7 days')
  ) end
  from app.items i
  join app.seller_listings l on l.item_id = i.id and l.active and l.trade_key is not null
  join app.seller_operations p on p.item_id = i.id and p.payload->>'trade_key' = l.trade_key and app.yahoo_shipping_code_waiting_failure(p)
  where i.id = p_item_id and i.sales_channel = 'ヤフオク'
$function$;
revoke all on function app.yahoo_shipping_wait_state(uuid) from public, anon;
grant execute on function app.yahoo_shipping_wait_state(uuid) to authenticated;
-- seller_operation_context は呼び出した人の権限で動くので、行の中身だけを見る判定関数も許可する（データは読まない）。
grant execute on function app.yahoo_shipping_code_waiting_failure(app.seller_operations) to authenticated;

do $rewrite$
declare
  src text := pg_get_functiondef('app.seller_operation_context(uuid)'::regprocedure);
  old_text text := $a$'operations',coalesce($a$;
begin
  if strpos(src, 'yahoo_shipping_wait') > 0 then return; end if;
  if strpos(src, old_text) = 0 then raise exception '置き換え先が見つかりません'; end if;
  execute replace(src, old_text, $b$'yahoo_shipping_wait',app.yahoo_shipping_wait_state(i.id),
 'operations',coalesce($b$);
end
$rewrite$;
