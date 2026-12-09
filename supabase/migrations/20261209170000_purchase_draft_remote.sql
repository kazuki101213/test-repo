-- 2026-12-09 ユーザー指示：仕入れリストのブルーレイレコーダーだけ、リモコンがあるかないかを
-- Gemini で判定して、商品IDの右側に出す。
-- 拡張機能が仕入れの確認のついでに商品ページの説明文を読み（1件1回）、Edge関数 purchase-draft-remote が
-- 商品名と説明文から「あり／なし／不明」を判定して保存する。推測はしない（書いていなければ「不明」）。

alter table app.marketplace_purchase_drafts
  add column if not exists remote_status text,
  add column if not exists remote_reason text,
  add column if not exists remote_checked_at timestamptz,
  add column if not exists remote_attempts integer not null default 0,
  add column if not exists remote_attempted_at timestamptz;
alter table app.marketplace_purchase_drafts drop constraint if exists marketplace_purchase_drafts_remote_status_check;
alter table app.marketplace_purchase_drafts add constraint marketplace_purchase_drafts_remote_status_check
  check (remote_status is null or remote_status in ('あり','なし','不明'));
comment on column app.marketplace_purchase_drafts.remote_status is 'ブルーレイレコーダーのリモコン付属（Gemini判定：あり／なし／不明）';

-- ブルーレイレコーダー本体か（商品のAmazonカテゴリがブルーレイレコーダー、または商品名で判断。商品のカテゴリが誤っている例もあるため両方見る）。プレーヤー・付属品は除く。
create or replace function app.purchase_draft_is_recorder(p_product_id uuid, p_title text)
 returns boolean
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select case
    when exists (select 1 from app.products p where p.id = p_product_id and p.amazon_category_name = 'ブルーレイレコーダー') then true
    else normalize(coalesce(p_title,''), NFKC) ~* '(ブルー ?レイ ?(ディスク)? ?(/DVD)? ?レコーダ|BDレコーダ|blu-?ray ?(disc)? ?recorder|DIGA|ディーガ|DMR-|BDZ-|DBR-|[24]B-C[0-9])'
      and normalize(coalesce(p_title,''), NFKC) !~* '(プレーヤー|プレイヤー|DMP-|BDP-)'
      and not app.purchase_title_is_accessory(p_title)
  end;
$function$;

-- 拡張機能が呼ぶ：このアカウントの仕入れリストで、リモコンをまだ判定していないレコーダー（14日以内・最大5件）。
create or replace function app.purchase_draft_remote_targets(p_marketplace text, p_account_label text)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
begin
 if not(auth.uid() is not null and app.is_admin()) then raise exception '管理者認証が必要です'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'marketplace_item_id',t.marketplace_item_id,'marketplace_url',t.marketplace_url,'title',t.title))
   from (select d.id, d.marketplace_item_id, d.marketplace_url, d.title
     from app.marketplace_purchase_drafts d
     where d.state = 'draft' and d.remote_status is null
       and (d.marketplace = p_marketplace or (p_marketplace in ('ヤフフリ','PayPayフリマ') and d.marketplace in ('ヤフフリ','PayPayフリマ')))
       and d.account_label = p_account_label
       and d.first_seen_at > now() - interval '14 days'
       and nullif(btrim(d.marketplace_url),'') is not null
       -- 判定に失敗した商品は6時間あけて最大3回まで（失敗が続く商品が後ろの商品を詰まらせない）。
       and d.remote_attempts < 3
       and (d.remote_attempted_at is null or d.remote_attempted_at < now() - interval '6 hours')
       and app.purchase_draft_is_recorder(d.product_id, d.title)
     order by d.remote_attempted_at nulls first, d.first_seen_at
     limit 5) t), '[]'::jsonb);
end $function$;

revoke all on function app.purchase_draft_is_recorder(uuid, text) from public, anon;
grant execute on function app.purchase_draft_is_recorder(uuid, text) to authenticated, service_role;
revoke all on function app.purchase_draft_remote_targets(text, text) from public, anon;
grant execute on function app.purchase_draft_remote_targets(text, text) to authenticated;

-- Edge関数が Gemini を呼ぶ前に試行を記録する（失敗しても回数が残る）。
create or replace function app.purchase_draft_remote_attempt(p_draft_id uuid)
 returns void
 language sql
 security definer
 set search_path to ''
as $function$
  update app.marketplace_purchase_drafts
     set remote_attempts = remote_attempts + 1, remote_attempted_at = now()
   where id = p_draft_id and remote_status is null;
$function$;
revoke all on function app.purchase_draft_remote_attempt(uuid) from public, anon, authenticated;
grant execute on function app.purchase_draft_remote_attempt(uuid) to service_role;
