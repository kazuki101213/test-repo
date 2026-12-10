-- 2026-12-10 DMR-2X301・BD-NW1200：1時の判定で Gemini が一時的に失敗し、「6時間あける」条件のため翌日の1時まで判定し直されなかった。
-- 判定に失敗した商品は1時間あけて最大3回までにする（仕入れの取り込みを手で動かしたときにも判定し直せる）。
-- あわせて、商品名だけで見分けるとき、SHARPのレコーダーの型番（BD-NW・BD-NT・BD-UT など）もレコーダーとして扱う。
-- （BD-HP は Amazonの分類がブルーレイプレーヤーなので入れない。）
create or replace function app.purchase_draft_is_recorder(p_product_id uuid, p_title text)
 returns boolean
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select case
    when exists (select 1 from app.products p where p.id = p_product_id and p.amazon_category_name = 'ブルーレイレコーダー') then true
    else normalize(coalesce(p_title,''), NFKC) ~* '(ブルー ?レイ ?(ディスク)? ?(/DVD)? ?レコーダ|BDレコーダ|blu-?ray ?(disc)? ?recorder|DIGA|ディーガ|DMR-|BDZ-|DBR-|[24]B-C[0-9]|BD-(NW|NT|NS|UT|UW|WW|HDW)[0-9])'
      and normalize(coalesce(p_title,''), NFKC) !~* '(プレーヤー|プレイヤー|DMP-|BDP-)'
      and not app.purchase_title_is_accessory(p_title)
  end;
$function$;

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
       -- 判定に失敗した商品は1時間あけて最大3回まで（失敗が続く商品が後ろの商品を詰まらせない）。
       and d.remote_attempts < 3
       and (d.remote_attempted_at is null or d.remote_attempted_at < now() - interval '1 hour')
       and app.purchase_draft_is_recorder(d.product_id, d.title)
     order by d.remote_attempted_at nulls first, d.first_seen_at
     limit 5) t), '[]'::jsonb);
end $function$;

revoke all on function app.purchase_draft_is_recorder(uuid, text) from public, anon;
grant execute on function app.purchase_draft_is_recorder(uuid, text) to authenticated, service_role;
revoke all on function app.purchase_draft_remote_targets(text, text) from public, anon;
grant execute on function app.purchase_draft_remote_targets(text, text) to authenticated;
