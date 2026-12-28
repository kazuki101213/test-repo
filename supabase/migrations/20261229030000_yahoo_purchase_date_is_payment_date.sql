-- 2026-12-29 ユーザー指示「購入日がヤフオク落札日になっちゃってるから、購入日は支払い日だから、それを変えるようにしてほしい」：
-- ヤフオクの仕入れリストの購入日を、落札日ではなく支払い日にする。
-- ・支払い日＝拡張機能「商品リスト登録」が支払い画面（購入を確定する前の画面）を最後に読んだ日（日本時間）。
--   支払い画面は支払うと開けなくなるので、最後に読んだ日が支払った日になる。
-- ・まだ支払い画面を読んでいない商品は、今までどおり落札日のまま（空欄にしない）。paid_on が空なので画面で見分けられる。
-- ・そのあとの取り込みが落札日を送ってきても、支払い日より前には戻さない。
-- ・変えるのは仕入れリスト（state='draft'）のヤフオクだけ。登録済みの商品・SKU・ほかの仕入先は変えない。

alter table app.marketplace_purchase_drafts add column if not exists paid_on date;
comment on column app.marketplace_purchase_drafts.paid_on is '支払い画面を最後に読んだ日（日本時間・ヤフオクだけ）。空なら purchased_at は落札日のまま';

create or replace function app.use_yahoo_payment_date()
returns trigger language plpgsql security definer set search_path to '' as $function$
begin
  if new.marketplace<>'ヤフオク' or new.state<>'draft' then return new; end if;
  -- 夜の取り込みより先に支払っていたら、控えは先に届いている
  if tg_op='INSERT' and new.paid_on is null then
    select (o.observed_at at time zone 'Asia/Tokyo')::date into new.paid_on
      from app.purchase_payment_observations o
      where o.marketplace=new.marketplace and o.marketplace_item_id=new.marketplace_item_id;
  end if;
  -- greatest は空を無視する：未払いなら落札日のまま、支払い日があればそれより前に戻さない
  new.purchased_at := greatest(new.purchased_at,new.paid_on);
  return new;
end $function$;
drop trigger if exists marketplace_purchase_drafts_yahoo_payment_date on app.marketplace_purchase_drafts;
create trigger marketplace_purchase_drafts_yahoo_payment_date
  before insert or update of purchased_at,paid_on on app.marketplace_purchase_drafts
  for each row execute function app.use_yahoo_payment_date();

create or replace function app.apply_yahoo_payment_date()
returns trigger language plpgsql security definer set search_path to '' as $function$
begin
  update app.marketplace_purchase_drafts d
     set paid_on=(new.observed_at at time zone 'Asia/Tokyo')::date
   where d.marketplace='ヤフオク' and d.marketplace_item_id=new.marketplace_item_id and d.state='draft'
     and d.paid_on is distinct from (new.observed_at at time zone 'Asia/Tokyo')::date;
  return new;
end $function$;
drop trigger if exists purchase_payment_observations_yahoo_payment_date on app.purchase_payment_observations;
create trigger purchase_payment_observations_yahoo_payment_date
  after insert or update of observed_at on app.purchase_payment_observations
  for each row when (new.marketplace='ヤフオク') execute function app.apply_yahoo_payment_date();

revoke all on function app.use_yahoo_payment_date() from public,anon,authenticated;
revoke all on function app.apply_yahoo_payment_date() from public,anon,authenticated;

-- 今の仕入れリストのうち、もう支払い画面を読んである商品
update app.marketplace_purchase_drafts d
   set paid_on=(o.observed_at at time zone 'Asia/Tokyo')::date
  from app.purchase_payment_observations o
 where d.marketplace='ヤフオク' and d.state='draft' and d.paid_on is null
   and o.marketplace=d.marketplace and o.marketplace_item_id=d.marketplace_item_id;
