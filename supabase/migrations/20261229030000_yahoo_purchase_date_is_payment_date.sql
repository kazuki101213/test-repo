-- 2026-12-29 ユーザー指示「購入日がヤフオク落札日になっちゃってるから、購入日は支払い日だから、それを変えるようにしてほしい」
--   「日付が入っちゃうと、登録ボタンを押すとエラーにならずに登録されちゃうから、ハイフンにするか、購入日にしたい」：
-- ヤフオクの仕入れリストの購入日には、落札日を入れない。支払い日が分かればその日、分からなければ空（画面では「—」）にする。
-- ・支払い日＝拡張機能「商品リスト登録」が支払い画面（購入を確定する前の画面）を最後に読んだ日（日本時間）。
--   支払い画面は支払うと開けなくなるので、最後に読んだ日が支払った日になる。
-- ・落札日は won_on に残す（取り込みの範囲・追跡番号の巡回で使う）。
-- ・取り込みが同じ商品をもう一度送ってきても、仕入れリストの購入日は変えない。
-- ・購入日が空のままでは在庫にも予備にも登録できない。
-- ・変えるのは仕入れリスト（state='draft'）のヤフオクだけ。登録済みの商品・SKU・ほかの仕入先は変えない。

alter table app.marketplace_purchase_drafts add column if not exists won_on date;
comment on column app.marketplace_purchase_drafts.won_on is 'ヤフオクの落札日。purchased_at（購入日）には支払い日だけを入れ、分からなければ空にする';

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
      where o.marketplace=new.marketplace and o.marketplace_item_id=new.marketplace_item_id
        and (new.won_on is null or (o.observed_at at time zone 'Asia/Tokyo')::date>=new.won_on));
  end if;
  return new;
end $function$;
drop trigger if exists marketplace_purchase_drafts_yahoo_payment_date on app.marketplace_purchase_drafts;
create trigger marketplace_purchase_drafts_yahoo_payment_date
  before insert on app.marketplace_purchase_drafts
  for each row when (new.marketplace='ヤフオク' and new.state='draft') execute function app.use_yahoo_payment_date();

create or replace function app.apply_yahoo_payment_date()
returns trigger language plpgsql security definer set search_path to '' as $function$
declare v_paid date := (new.observed_at at time zone 'Asia/Tokyo')::date;
begin
  update app.marketplace_purchase_drafts d set purchased_at=v_paid
   where d.marketplace='ヤフオク' and d.marketplace_item_id=new.marketplace_item_id and d.state='draft'
     and (d.won_on is null or v_paid>=d.won_on) and d.purchased_at is distinct from v_paid;
  return new;
end $function$;
drop trigger if exists purchase_payment_observations_yahoo_payment_date on app.purchase_payment_observations;
create trigger purchase_payment_observations_yahoo_payment_date
  after insert or update of observed_at on app.purchase_payment_observations
  for each row when (new.marketplace='ヤフオク') execute function app.apply_yahoo_payment_date();

-- 画面を通らない登録でも、購入日が空のままなら止める（空だと SKU に今日の日付が入ってしまう）。
create or replace function app.require_yahoo_payment_date()
returns trigger language plpgsql set search_path to '' as $function$
begin
  raise exception '購入日（支払った日）を入力してください。' using errcode='22023';
end $function$;
drop trigger if exists items_00_require_yahoo_payment_date on app.items;
create trigger items_00_require_yahoo_payment_date
  before insert on app.items
  for each row when (new.marketplace='ヤフオク' and new.source_purchase_draft_id is not null and new.purchased_at is null)
  execute function app.require_yahoo_payment_date();

revoke all on function app.use_yahoo_payment_date() from public,anon,authenticated;
revoke all on function app.apply_yahoo_payment_date() from public,anon,authenticated;
revoke all on function app.require_yahoo_payment_date() from public,anon,authenticated;

-- 追跡番号の巡回は購入日で範囲を決めている。購入日が空のヤフオクも、落札日を使って今までどおり読む。
-- （本番の関数は 20261215 に予備の分が足されていて、この場所の migrations と形が違うため、該当の所だけを置き換える）
do $patch$
declare
  v_fn regprocedure := 'app.marketplace_tracking_candidates(app.marketplace)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
begin
  if position('d.won_on' in v_def)>0 then return; end if;
  v_def := replace(v_def,'max(d.purchased_at) purchased_at','max(coalesce(d.purchased_at,d.won_on)) purchased_at');
  v_def := replace(v_def,'d.account_label,d.purchased_at,d.title','d.account_label,coalesce(d.purchased_at,d.won_on) purchased_at,d.title');
  v_def := replace(v_def,'and d.purchased_at between cutoff and today','and coalesce(d.purchased_at,d.won_on) between cutoff and today');
  if (length(v_def)-length(replace(v_def,'coalesce(d.purchased_at,d.won_on)','')))/length('coalesce(d.purchased_at,d.won_on)')<>2 then
    raise exception 'marketplace_tracking_candidates の形が想定と違います';
  end if;
  execute v_def;
end $patch$;

-- 今の仕入れリスト：落札日を won_on に移し、支払い画面を読んである商品だけ支払い日を入れる。
update app.marketplace_purchase_drafts d
   set won_on=d.purchased_at,
       purchased_at=(select (o.observed_at at time zone 'Asia/Tokyo')::date from app.purchase_payment_observations o
         where o.marketplace=d.marketplace and o.marketplace_item_id=d.marketplace_item_id
           and (d.purchased_at is null or (o.observed_at at time zone 'Asia/Tokyo')::date>=d.purchased_at))
 where d.marketplace='ヤフオク' and d.state='draft' and d.won_on is null;
