-- 2026-12-07 ユーザー指示（受取ボタンの続き）：
--  1) 受取の取引メッセージ（受取評価が少し遅れます）は、ヤフオク・メルカリに加えてヤフフリ・ラクマにも送る。
--  2) メルカリは、アプリで「受取」を押した取引を、毎晩の受取評価の巡回で受取評価する
--     （サイトの「配達済み」表示を待たない。今までの「届いたら評価」「検品後に評価」はそのまま）。

-- 既存の関数本体に差分だけを当てる。対象の文字列が見つからなければ止める（黙って変えない）。
create or replace function pg_temp.patch_function(p_sig regprocedure, p_from text, p_to text)
returns void language plpgsql as $$
declare src text:=pg_get_functiondef(p_sig); n int;
begin
  n:=(length(src)-length(replace(src,p_from,'')))/greatest(length(p_from),1);
  if n<>1 then raise exception 'patch target count % in %: %', n, p_sig, left(p_from,80); end if;
  execute replace(src,p_from,p_to);
end $$;

-- 1) 受取メッセージの送り先：ヤフフリ（Yahoo!フリマ1・2）とラクマ（ラクマ1）も
select pg_temp.patch_function('app.queue_supplier_receipt_message(uuid)'::regprocedure,
$x$and i.marketplace in ('ヤフオク','メルカリ')$x$,
$x$and i.marketplace in ('ヤフオク','メルカリ','ヤフフリ','ラクマ')$x$);
select pg_temp.patch_function('app.queue_supplier_receipt_message(uuid)'::regprocedure,
$x$when 'メルカリ1' then 'mercari-1' when 'メルカリ2' then 'mercari-2' end;$x$,
$x$when 'メルカリ1' then 'mercari-1' when 'メルカリ2' then 'mercari-2'
      when 'Yahoo!フリマ1' then 'flea-1' when 'Yahoo!フリマ2' then 'flea-2' when 'ラクマ1' then 'rakuma-1' end;$x$);

-- 2) メルカリ：受取を押した取引は受取評価してよい（検品前・不良や返品・評価済みは今までどおり除く）
create or replace function app.mercari_received_ready(p_item app.items)
returns boolean language sql stable security definer set search_path to ''
as $$ select (p_item).received_at is not null and app.mercari_arrival_candidate(p_item) $$;
revoke all on function app.mercari_received_ready(app.items) from public, anon;
grant execute on function app.mercari_received_ready(app.items) to authenticated, service_role;

select pg_temp.patch_function('app.marketplace_receipt_context(app.marketplace,text)'::regprocedure,
$x$      when p_marketplace='メルカリ' and app.mercari_arrival_ready(i) then 'arrival'$x$,
$x$      when p_marketplace='メルカリ' and app.mercari_received_ready(i) then 'received'
      when p_marketplace='メルカリ' and app.mercari_arrival_ready(i) then 'arrival'$x$);

-- 拡張機能へ「アプリで受取済み」（received）を渡す。受取済みなら配達済みの表示を待たずに評価へ進む。
create or replace function app.extension_mercari_arrival_targets()
returns jsonb language plpgsql stable security definer set search_path to ''
as $function$
begin
  if auth.uid() is null or not app.is_admin() then
    raise exception '管理者認証が必要です' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', x.id, 'marketplace_item_id', x.marketplace_item_id, 'account', x.purchase_account_id,
                                        'received', x.received)
                     order by x.purchased_at, x.id)
    from (
      -- received は評価する対象の商品そのもので見る（同じ取引IDの別の行や別アカウントを根拠にしない）。
      -- 拡張機能は対象の id で marketplace_receipt_context を確かめ直し、その商品の受取済みで評価する。
      select distinct on (i.marketplace_item_id) i.id, i.marketplace_item_id, i.purchase_account_id, i.purchased_at,
        app.mercari_received_ready(i) as received
      from app.items i
      where app.mercari_arrival_candidate(i)
      -- 受取済みの行を先に選ぶ（本体と付属品が同じ取引のとき）
      order by i.marketplace_item_id, (i.received_at is null), i.is_accessory, i.id
    ) x
  ), '[]'::jsonb);
end $function$;
