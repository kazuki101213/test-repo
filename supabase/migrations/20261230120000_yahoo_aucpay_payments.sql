-- 2026-12-30 ユーザー指示（通話「作って。」）：Yahoo!かんたん決済の「支払い一覧」から、ヤフオクとYahoo!フリマの仕入れの
-- 「支払ったカード」と「金額」を、拡張機能「フリマ取引サポート」が1時間おきに読んで控える。
-- ・控えは決済ごとに1行（決済ID）。まとめ買いは代表の商品IDと合計金額で1行。
-- ・登録済みの商品・仕入れリストの金額やカードは書き換えない（書き換えてよいかは未確認）。
-- ・支払い方法の控え（purchase_payment_observations）がまだ無い商品にだけ控えを足す（今ある record_purchase_payment と同じ決まり。前からある控えは上書きしない）。
--   これで、まだ登録していない商品は登録の画面でカードが最初から入り、「—」で登録した商品は空のカードだけが埋まる（今の決まりのまま）。

create table if not exists app.yahoo_aucpay_payments (
  settle_id           text primary key check (settle_id ~ '^[0-9]{8,20}$'),
  account_label       text not null check (char_length(account_label) between 1 and 40),
  marketplace         text not null check (marketplace in ('ヤフオク', 'ヤフフリ')),
  marketplace_item_id text not null check (marketplace_item_id ~ '^[a-z]?[0-9]{6,12}$'),
  bundled             boolean not null default false,
  quantity            integer check (quantity between 1 and 999),
  handled_at          timestamptz not null,
  item_amount         integer check (item_amount >= 0),
  shipping_amount     integer check (shipping_amount >= 0),
  coupon_amount       integer check (coupon_amount >= 0),
  fee_amount          integer check (fee_amount >= 0),
  total_amount        integer not null check (total_amount >= 0),
  method              text not null check (method in ('card', 'balance', 'other')),
  card_brand          text check (char_length(card_brand) <= 40),
  card_last4          text check (card_last4 ~ '^[0-9]{4}$'),
  method_label        text not null check (char_length(method_label) between 1 and 80),
  status              text check (char_length(status) <= 40),
  first_read_at       timestamptz not null default now(),
  read_at             timestamptz not null default now(),
  check ((method = 'card') = (card_last4 is not null))
);
create index if not exists yahoo_aucpay_payments_item_idx on app.yahoo_aucpay_payments (marketplace, marketplace_item_id);
comment on table app.yahoo_aucpay_payments is 'Yahoo!かんたん決済の支払い明細の控え（ヤフオク・Yahoo!フリマの仕入れ。読むだけ・決済ごとに1行）';
alter table app.yahoo_aucpay_payments enable row level security;
revoke all on app.yahoo_aucpay_payments from public, anon, authenticated;

-- 拡張機能から：一覧で見えた決済IDのうち、もう控えてあるもの。
create or replace function app.yahoo_aucpay_known(p_settle_ids text[])
returns jsonb language plpgsql stable security definer set search_path to '' as $$
begin
  if not (auth.uid() is not null and app.is_admin()) then raise exception '管理者認証が必要です' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(p.settle_id order by p.settle_id) from app.yahoo_aucpay_payments p
    where p.settle_id = any((coalesce(p_settle_ids, '{}'::text[]))[1:200])), '[]'::jsonb);
end $$;

-- 拡張機能から：明細を1件控える。支払い方法の控えが無い商品なら控えを足し、足した時だけ true。
create or replace function app.yahoo_aucpay_record(p jsonb)
returns boolean language plpgsql security definer set search_path to '' as $$
declare
  v_market text := p->>'marketplace';
  v_item text := p->>'item_id';
  v_method text := p->>'method';
  v_last4 text := nullif(p->>'card_last4', '');
  v_label text := left(btrim(regexp_replace(coalesce(p->>'method_label', ''), '\s+', ' ', 'g')), 80);
  v_handled timestamptz := (p->>'handled_at')::timestamptz;
  v_added integer;
  v_card uuid;
begin
  if not (auth.uid() is not null and app.is_admin()) then raise exception '管理者認証が必要です' using errcode = '42501'; end if;
  if v_handled > now() + interval '10 minutes' then raise exception '取扱日を確認してください。' using errcode = '22023'; end if;
  insert into app.yahoo_aucpay_payments (settle_id, account_label, marketplace, marketplace_item_id, bundled, quantity, handled_at,
    item_amount, shipping_amount, coupon_amount, fee_amount, total_amount, method, card_brand, card_last4, method_label, status)
  values (p->>'settle_id', p->>'account_label', v_market, v_item, coalesce((p->>'bundled')::boolean, false), (p->>'quantity')::integer, v_handled,
    (p->>'item_amount')::integer, (p->>'shipping_amount')::integer, (p->>'coupon_amount')::integer, (p->>'fee_amount')::integer,
    (p->>'total_amount')::integer, v_method, nullif(p->>'card_brand', ''), v_last4, v_label, nullif(p->>'status', ''))
  on conflict (settle_id) do update set
    account_label = excluded.account_label, marketplace = excluded.marketplace, marketplace_item_id = excluded.marketplace_item_id,
    bundled = excluded.bundled, quantity = excluded.quantity, handled_at = excluded.handled_at,
    item_amount = excluded.item_amount, shipping_amount = excluded.shipping_amount, coupon_amount = excluded.coupon_amount,
    fee_amount = excluded.fee_amount, total_amount = excluded.total_amount, method = excluded.method,
    card_brand = excluded.card_brand, card_last4 = excluded.card_last4, method_label = excluded.method_label,
    status = excluded.status, read_at = now();

  -- 前からある控え（購入手続きの画面で読んだもの・手で直したもの）は変えない：無い時だけ足す（on conflict do nothing で、同時に書かれても上書きしない）
  insert into app.purchase_payment_observations (marketplace, marketplace_item_id, method, card_last4, label, observed_at, recorded_by, after_purchase)
  values (v_market, v_item, v_method, case when v_method = 'card' then v_last4 end,
    case when v_method = 'card' then v_label else coalesce(nullif(btrim(regexp_replace(v_label, '[0-9０-９]', '', 'g')), ''), 'その他') end,
    now(), auth.uid(), true)
  on conflict (marketplace, marketplace_item_id) do nothing;
  get diagnostics v_added = row_count;
  if v_added = 0 then return false; end if;

  -- 足した控えで、空のカードだけ埋める（record_purchase_payment と同じ条件。手で入れたカードは変えない）
  v_card := app.purchase_payment_card(v_market, v_item);
  if v_card is not null then
    begin
      update app.items i set card_id = v_card
      where i.card_id is null and i.source_purchase_draft_id is not null
        and i.created_at >= timestamptz '2026-12-27 16:00:00+09'
        and i.marketplace::text = v_market and i.marketplace_item_id = v_item;
    exception when others then
      raise warning '支払い方法の空欄を埋められませんでした: %', sqlerrm;
    end;
  end if;
  return true;
end $$;

revoke all on function app.yahoo_aucpay_known(text[]) from public, anon;
revoke all on function app.yahoo_aucpay_record(jsonb) from public, anon;
grant execute on function app.yahoo_aucpay_known(text[]) to authenticated;
grant execute on function app.yahoo_aucpay_record(jsonb) to authenticated;
