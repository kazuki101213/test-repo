-- 2026-12-29 ユーザー指示：メルカリは、追跡番号がアプリに入っていて、取引画面で配達済みになっている購入を受取評価する。
-- 2026-12-12 に外した「配達済み」の条件を、追跡番号があることを足して戻す（20261212080000 で外したもの）。
-- 「受取」を押したもの（received）、検品済み（own）などの今までの条件はそのまま。
-- 動作不良・破損・返品・予備・メルカリShopsは、今までどおり app.mercari_arrival_candidate で外れる。

create or replace function app.mercari_arrival_ready(p_item app.items)
returns boolean language sql stable security definer set search_path = '' as $$
  select app.mercari_arrival_candidate(p_item)
    -- アプリに追跡番号が入っていること
    and nullif(btrim((p_item).tracking_no), '') is not null
    -- 購入したアカウントの取引画面で「配達済み」を確かめた記録があること
    and exists(select 1 from app.mercari_arrival_confirmations c where c.marketplace_item_id = (p_item).marketplace_item_id
                 and ((p_item).purchase_account_id is null or c.account_id = (p_item).purchase_account_id))
    -- サイトで評価済みと分かっている購入は、もう一度送らない
    and not app.purchase_receipt_evaluated('メルカリ', (p_item).marketplace_item_id);
$$;
revoke all on function app.mercari_arrival_ready(app.items) from public, anon;
grant execute on function app.mercari_arrival_ready(app.items) to authenticated;

do $rewrite$
declare
  src text;
  old_text constant text := E'\n      when p_marketplace=''メルカリ'' and app.mercari_received_ready(i) then ''received''';
begin
  src := pg_get_functiondef('app.marketplace_receipt_context(app.marketplace,text)'::regprocedure);
  if strpos(src, 'app.mercari_arrival_ready(i)') > 0 then
    raise exception '配達済みの条件がすでに入っています';
  end if;
  if (length(src) - length(replace(src, old_text, ''))) / length(old_text) <> 1 then
    raise exception '受取評価の条件の置き換え先が1か所に決まりません';
  end if;
  -- 「受取」を押したものは今までどおり received のまま。その次に配達済みを見る
  execute replace(src, old_text, old_text ||
    E'\n      when p_marketplace=''メルカリ'' and app.mercari_arrival_ready(i) then ''arrival''');
end
$rewrite$;

notify pgrst, 'reload schema';
