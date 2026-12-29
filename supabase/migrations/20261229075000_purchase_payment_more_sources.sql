-- 2026-12-27 ユーザー指示「判断できなかったらハイフンにしてほしい」「なるだけハイフンをなくす」：
-- 支払い方法の控えを増やす。
-- ・Yahoo!ショッピングの注文詳細（買ったあとの画面）に出る支払い方法も控える。
-- ・仕入れリストから「—」のまま登録したあとに控えが届いたら、空欄だけを埋める。
--   人が選んだ支払い方法は変えない。この変更より前に登録した商品にも触らない。

alter table app.purchase_payment_observations drop constraint purchase_payment_observations_marketplace_check;
alter table app.purchase_payment_observations add constraint purchase_payment_observations_marketplace_check
  check (marketplace in ('メルカリ', 'ヤフオク', 'ヤフフリ', 'ラクマ', 'Yahoo！ショッピング'));

-- 控えに対応する支払い方法（分からなければ null）。在庫登録の画面と、あとから空欄を埋める処理で同じ決まりを使う。
create or replace function app.purchase_payment_card(p_marketplace text, p_item_id text)
returns uuid
language sql
stable
security definer
set search_path = app, public
as $$
  select coalesce(nc.id, lc.id, bc.id)
  from app.purchase_payment_observations o
  left join app.payment_card_numbers n on n.last4 = o.card_last4
  left join app.payment_cards nc on nc.id = n.card_id and nc.is_active and not nc.expense_only
  -- カード以外の支払いは、控えの名前と同じ名前の支払い方法を使う。
  -- 「PayPayクレジット」「PayPayあと払い」は PayPayカード と同じもの。
  left join lateral (
    select c.id from app.payment_cards c
    where o.method = 'other' and c.is_active and not c.expense_only
      and c.name = case when o.label like 'PayPayあと払い%' or o.label like 'PayPayクレジット%' then 'PayPayカード' else o.label end
    limit 1
  ) lc on true
  -- 残高払い：メルカリはメルカリ残高、ヤフオク・Yahoo!フリマ・Yahoo!ショッピングはPayPay残高。
  left join lateral (
    select c.id from app.payment_cards c
    where o.method = 'balance' and c.is_active
      and c.name = case when o.marketplace = 'メルカリ' then 'メルカリ残高'
                        when o.marketplace in ('ヤフオク', 'ヤフフリ', 'Yahoo！ショッピング') then 'PayPay残高' end
    limit 1
  ) bc on true
  where o.marketplace = p_marketplace and o.marketplace_item_id = btrim(p_item_id);
$$;
revoke all on function app.purchase_payment_card(text, text) from public, anon, authenticated;

create or replace function app.purchase_payment_hint(p_marketplace text, p_item_id text)
returns table (method text, card_last4 text, label text, card_id uuid, card_name text, observed_at timestamptz)
language sql
stable
security definer
set search_path = app, public
as $$
  select o.method, o.card_last4, o.label, c.id, c.name, o.observed_at
  from app.purchase_payment_observations o
  left join app.payment_cards c on c.id = app.purchase_payment_card(o.marketplace, o.marketplace_item_id)
  where app.current_role() is not null
    and o.marketplace = p_marketplace and o.marketplace_item_id = btrim(p_item_id);
$$;

-- 2026-12-29：ヤフオクの購入日は「支払い画面を読んだ日」（20261229030000）。買ったあとの画面はいつでも開けるので、
-- そこから読んだ控え（after_purchase）は、支払い方法だけに使い、購入日には使わない。
alter table app.purchase_payment_observations add column if not exists after_purchase boolean not null default false;
comment on column app.purchase_payment_observations.after_purchase is '買ったあとの画面から読んだ控え。支払い日としては使わない';

-- 引数を足すので作り直す（前の拡張機能は5つの引数のまま呼べる）
drop function if exists app.record_purchase_payment(text, text, text, text, text);
create or replace function app.record_purchase_payment(
  p_marketplace text, p_item_id text, p_method text, p_last4 text, p_label text, p_after_purchase boolean default false
) returns void
language plpgsql
security definer
set search_path = app, public
as $$
declare
  v_card uuid;
  v_label text := left(btrim(regexp_replace(coalesce(p_label, ''), '\s+', ' ', 'g')), 80);
  v_last4 text := case when p_method = 'card' then p_last4 end;
begin
  if app.current_role() is null then
    raise exception '有効な担当者アカウントでログインしてください。' using errcode = '42501';
  end if;
  if coalesce(p_after_purchase, false) then
    -- 支払い画面で読んだ日（observed_at）は残す。支払い方法だけを新しくする
    insert into app.purchase_payment_observations (marketplace, marketplace_item_id, method, card_last4, label, observed_at, recorded_by, after_purchase)
    values (p_marketplace, btrim(p_item_id), p_method, v_last4, v_label, now(), auth.uid(), true)
    on conflict (marketplace, marketplace_item_id) do update
      set method = excluded.method, card_last4 = excluded.card_last4, label = excluded.label, recorded_by = excluded.recorded_by;
  else
    insert into app.purchase_payment_observations (marketplace, marketplace_item_id, method, card_last4, label, observed_at, recorded_by, after_purchase)
    values (p_marketplace, btrim(p_item_id), p_method, v_last4, v_label, now(), auth.uid(), false)
    on conflict (marketplace, marketplace_item_id) do update
      set method = excluded.method, card_last4 = excluded.card_last4, label = excluded.label,
          observed_at = excluded.observed_at, recorded_by = excluded.recorded_by, after_purchase = false;
  end if;

  v_card := app.purchase_payment_card(p_marketplace, p_item_id);
  if v_card is null then return; end if;
  -- 空欄を埋められなくても、控えそのものは残す
  begin
    update app.items i set card_id = v_card
    where i.card_id is null
      and i.source_purchase_draft_id is not null
      and i.created_at >= timestamptz '2026-12-27 16:00:00+09'
      and i.marketplace::text = p_marketplace
      and i.marketplace_item_id = btrim(p_item_id);
  exception when others then
    raise warning '支払い方法の空欄を埋められませんでした: %', sqlerrm;
  end;
end;
$$;

revoke all on function app.record_purchase_payment(text, text, text, text, text, boolean) from public, anon;
revoke all on function app.purchase_payment_hint(text, text) from public, anon;
grant execute on function app.record_purchase_payment(text, text, text, text, text, boolean) to authenticated;
grant execute on function app.purchase_payment_hint(text, text) to authenticated;

-- 購入日（20261229030000）：買ったあとの画面の控えは使わない。ほかは前と同じ。
create or replace function app.use_yahoo_payment_date()
returns trigger language plpgsql security definer set search_path to '' as $function$
declare v_known date; v_found boolean;
begin
  new.won_on := new.purchased_at;
  select true,d.purchased_at into v_found,v_known from app.marketplace_purchase_drafts d
    where d.marketplace=new.marketplace and d.marketplace_item_id=new.marketplace_item_id and d.bundle_index=new.bundle_index;
  if v_found then
    -- もうある行の取り込み直し（on conflict do update）：購入日は今のまま
    new.purchased_at := v_known;
  else
    -- 夜の取り込みより先に支払っていたら、控えは先に届いている。落札より前に見ただけの画面は使わない
    new.purchased_at := (select (o.observed_at at time zone 'Asia/Tokyo')::date from app.purchase_payment_observations o
      where o.marketplace=new.marketplace and o.marketplace_item_id=new.marketplace_item_id and not o.after_purchase
        and (new.won_on is null or (o.observed_at at time zone 'Asia/Tokyo')::date>=new.won_on));
  end if;
  return new;
end $function$;
drop trigger if exists purchase_payment_observations_yahoo_payment_date on app.purchase_payment_observations;
create trigger purchase_payment_observations_yahoo_payment_date
  after insert or update of observed_at on app.purchase_payment_observations
  for each row when (new.marketplace='ヤフオク' and not new.after_purchase) execute function app.apply_yahoo_payment_date();
