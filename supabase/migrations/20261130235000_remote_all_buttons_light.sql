-- 動作不良報告のテンプレートの「リモコン発光」を「リモコン全ボタン発光」に変える（2026-11-30 ユーザー指示）。
-- 以降は「リモコン全ボタン発光◯」＝リモコン動作OK。リモコン操作の◯×は受取評価（予備）の判定に関係しない。
-- 前の文言「リモコン発光◯」で書かれた既存のコメントは、同じ項目として扱う。

create or replace function app.spare_from_yahoo_malfunction_body(p_source_sku text)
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
       and b.workflow_decision = 'yahoo'
       and b.malfunction_comment ~ 'リモコン(全ボタン)?発光[[:space:]]*[◯○〇]')
$function$;
comment on function app.spare_from_yahoo_malfunction_body(text) is
  '予備の元の本体が動作不良→ヤフオク販売で、動作不良のコメントが「リモコン全ボタン発光◯」（旧「リモコン発光◯」）なら true（受取評価（予備）の対象）';
