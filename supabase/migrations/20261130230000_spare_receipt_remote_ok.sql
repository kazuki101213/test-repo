-- 「受取評価（予備）」は、動作不良のコメントでリモコン関連に◯が付いたものだけに出す（2026-11-30 ユーザー指示）。
-- ユーザーの指示：動作不良からヤフオク販売にしたとき、動作不良のコメントでリモコン関連が◯なら、
-- リモコンの動作確認ができているので、そのリモコンの受取評価をする。
-- 前の版（PR #880）は「ヤフオク販売にした」だけを見て、コメントの◯×を見ていなかった（2530 はリモコン操作×でも出ていた）。
-- 判定：元の本体が workflow_decision = 'yahoo' で、malfunction_comment に「リモコン操作◯」と「リモコン発光◯」が両方ある。
-- （◯は ◯・○・〇 のどれでもよい。項目のない古い書き方のコメントは確認できないので出さない。）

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
       and b.malfunction_comment ~ 'リモコン操作[[:space:]]*[◯○〇]'
       and b.malfunction_comment ~ 'リモコン発光[[:space:]]*[◯○〇]')
$function$;
comment on function app.spare_from_yahoo_malfunction_body(text) is
  '予備の元の本体が動作不良→ヤフオク販売で、動作不良のコメントのリモコン操作・リモコン発光が両方◯なら true（受取評価（予備）の対象）';
