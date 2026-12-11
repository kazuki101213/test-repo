-- 2026-12-11 ユーザー指示「なんでリモコン不明・記載なしなのか。原因を突き止めて改善」：
-- 仕入れリストのリモコン判定を、ブルーレイレコーダーだけでなくブルーレイプレーヤーにも広げる（DBP-S450・BD-HP90 などに表示が無かった）。
-- リモコン単体などの付属品の出品は、これまでどおり判定しない。
-- 関数名は呼び出し元（Edge関数 purchase-draft-remote）と合わせるため変えない。
create or replace function app.purchase_draft_is_recorder(p_product_id uuid, p_title text)
 returns boolean
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select case
    -- 商品マスタの分類が一致しても、リモコン単体・電源ケーブル単体の出品（「〜用リモコン」「N2QA…」「GB331PA」など）は除く（Codex指摘）。
    -- 「リモコン付き」「リモコンなし」と書いた本体の出品は除かない（「リモコン」の語だけで外すと本体の多くが外れるため）。
    when exists (select 1 from app.products p where p.id = p_product_id and p.amazon_category_name in ('ブルーレイレコーダー','ブルーレイプレーヤー')) then
      normalize(coalesce(p_title,''), NFKC) !~* '(用|専用)\s*(の)?\s*(リモコン|電源\s*(ケーブル|コード))|(リモコン|電源\s*(ケーブル|コード))\s*(単品|のみ|だけ)|N2QA[A-Z0-9]|RMT-[A-Z0-9]|GB[0-9]{3}PA|SE-R[0-9]{4}|^\W*(シャープ|SHARP|ソニー|SONY|パナソニック|Panasonic|東芝|TOSHIBA)?\s*純正\s*リモコン'
    else normalize(coalesce(p_title,''), NFKC) ~* '(ブルー ?レイ ?(ディスク)? ?(/DVD)? ?(レコーダ|プレーヤ|プレイヤ)|BD ?(レコーダ|プレーヤ|プレイヤ)|blu-?ray ?(disc)? ?(recorder|player)|DIGA|ディーガ|DMR-|BDZ-|DBR-|DMP-|BDP-|DBP-|UBP-|[24]B-C[0-9]|BD-(NW|NT|NS|UT|UW|WW|HDW|HP)[0-9])'
      and not app.purchase_title_is_accessory(p_title)
  end;
$function$;

revoke all on function app.purchase_draft_is_recorder(uuid, text) from public, anon;
grant execute on function app.purchase_draft_is_recorder(uuid, text) to authenticated, service_role;

-- 古い決まりで「不明」になった未反映の仕入れを、新しい決まりで判定し直す（説明文は保存済みなので、次の取り込みで判定される）。
update app.marketplace_purchase_drafts
   set remote_status = null, remote_reason = null, remote_checked_at = null, remote_attempts = 0, remote_attempted_at = null
 where state = 'draft' and remote_status = '不明';
