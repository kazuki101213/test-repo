-- 2026-12-06 ユーザー指示：メルカリは、商品が届いたら受取評価する。検品済みになったら受取評価する今までの決まりも残す。
-- 「届いた」は、購入アカウントのメルカリの取引画面の配送状況が「配達済み」になっていること（拡張機能が画面で確かめて記録する）。
-- 対象：メルカリ（Shopsは除く。商品IDが m＋数字）で、まだ検品していない本体・付属品。予備・動作不良・破損・返品は対象外。
-- 届いた記録があれば、受取評価の送信条件（marketplace_receipt_context の receipt_ready）を満たす。

create table app.mercari_arrival_confirmations (
  marketplace_item_id text primary key check (marketplace_item_id ~ '^m[0-9]{6,20}$'),
  account_id text not null check (char_length(account_id) between 1 and 200),
  confirmed_at timestamptz not null default now()
);
alter table app.mercari_arrival_confirmations enable row level security;
revoke all on app.mercari_arrival_confirmations from public, anon, authenticated;

-- 届いたら受取評価する候補（まだ検品していないメルカリの購入）。
create function app.mercari_arrival_candidate(p_item app.items)
returns boolean language sql stable security definer set search_path = '' as $$
  select (p_item).marketplace = 'メルカリ'
    and coalesce((p_item).marketplace_item_id, '') ~ '^m[0-9]{6,20}$'
    and (p_item).inspected_at is null
    and (p_item).status::text in ('受取前', '検品中')
    and not coalesce((p_item).malfunction_reported, false)
    and (p_item).malfunction_reported_at is null
    and not coalesce((p_item).has_physical_damage, false)
    and (p_item).returned_on is null
    and (p_item).return_request_completed_at is null
    and (p_item).purchased_at >= current_date - 60
    and not app.receipt_item_is_spare_accessory(p_item)
    and not exists(select 1 from app.marketplace_extension_receipts r
      where r.marketplace = 'メルカリ' and r.marketplace_item_id = (p_item).marketplace_item_id)
    and not exists(select 1 from app.receipt_evaluation_tasks done join app.items d on d.id = done.item_id
      where done.completed_at is not null and d.marketplace = 'メルカリ'
        and d.marketplace_item_id = (p_item).marketplace_item_id);
$$;
revoke all on function app.mercari_arrival_candidate(app.items) from public, anon, authenticated;

-- 届いた記録がある候補か（受取評価の送信条件で使う。marketplace_receipt_context は呼んだ人の権限で動くため、ここだけ許す）。
create function app.mercari_arrival_ready(p_item app.items)
returns boolean language sql stable security definer set search_path = '' as $$
  select app.mercari_arrival_candidate(p_item)
    and exists(select 1 from app.mercari_arrival_confirmations c where c.marketplace_item_id = (p_item).marketplace_item_id
                 and ((p_item).purchase_account_id is null or c.account_id = (p_item).purchase_account_id));
$$;
revoke all on function app.mercari_arrival_ready(app.items) from public, anon;
grant execute on function app.mercari_arrival_ready(app.items) to authenticated;

-- 拡張機能：届いたか確かめに行く取引の一覧（管理者だけ）。
create function app.extension_mercari_arrival_targets()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not app.is_admin() then
    raise exception '管理者認証が必要です' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', x.id, 'marketplace_item_id', x.marketplace_item_id, 'account', x.purchase_account_id)
                     order by x.purchased_at, x.id)
    from (
      select distinct on (i.marketplace_item_id) i.id, i.marketplace_item_id, i.purchase_account_id, i.purchased_at
      from app.items i
      where app.mercari_arrival_candidate(i)
      order by i.marketplace_item_id, i.is_accessory, i.id
    ) x
  ), '[]'::jsonb);
end $$;
revoke all on function app.extension_mercari_arrival_targets() from public, anon;
grant execute on function app.extension_mercari_arrival_targets() to authenticated;

-- 拡張機能：取引画面で「配達済み」を確かめたら記録する（管理者だけ、候補の取引だけ、その購入アカウントの画面で見たときだけ）。
create function app.extension_record_mercari_arrival(p_item_id text, p_account_id text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not app.is_admin() then
    raise exception '管理者認証が必要です' using errcode = '42501';
  end if;
  if coalesce(p_item_id, '') !~ '^m[0-9]{6,20}$' then raise exception '商品IDが不正です'; end if;
  if nullif(btrim(p_account_id), '') is null or char_length(p_account_id) > 200 then
    raise exception 'アカウント識別が必要です';
  end if;
  if not exists(select 1 from app.items i where i.marketplace_item_id = p_item_id and app.mercari_arrival_candidate(i)
                  and (i.purchase_account_id is null or i.purchase_account_id = p_account_id)) then
    return false;
  end if;
  insert into app.mercari_arrival_confirmations(marketplace_item_id, account_id)
  values (p_item_id, p_account_id) on conflict (marketplace_item_id) do nothing;
  return true;
end $$;
revoke all on function app.extension_record_mercari_arrival(text, text) from public, anon;
grant execute on function app.extension_record_mercari_arrival(text, text) to authenticated;

-- 受取評価の送信条件に「メルカリで届いた」を足す（検品済み 'own' などの今までの条件はそのまま）。
do $rewrite$
declare
  src text;
  old_text constant text := '      when i.inspected_at is not null and (report.scope is null or i.inspected_at>p.malfunction_reported_at) then ''own''';
begin
  src := pg_get_functiondef('app.marketplace_receipt_context(app.marketplace,text)'::regprocedure);
  if strpos(src, old_text) = 0 then
    raise exception '受取評価の条件の置き換え先が見つかりません';
  end if;
  execute replace(src, old_text, old_text || E'\n' ||
    '      when p_marketplace=''メルカリ'' and app.mercari_arrival_ready(i) then ''arrival''');
end
$rewrite$;

notify pgrst, 'reload schema';
