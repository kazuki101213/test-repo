-- 2027-01-03 ユーザー指示（通話）：
--  「メーカー名…ルール違反」「前さ、分けたじゃん」「商品リストに入れた時に、一緒にこれはブルーレイですねとかやったじゃん」
--  「プラスで入ってくるやつは、Amazon のカテゴリーで分けてほしい。手入力で商品登録する際に、ブルーレイとかモニターで入れた場合は、それもブルーレイモニターだからね」
-- 入札（ヤフオク案件リストの判断・public-bid-catalog）で使う「ブルーレイ／モニター／それ以外」の区分を、商品ごとに1つ持つ（bid_kind）。
--  ・今ある商品（この変更を反映した時にすでにあった商品。bid_kind_legacy = true）：前に決めて付けてある区分のまま（app.product_work_stream と同じ：work_stream が先、
--    空ならサイズ区分 ブ＝ブルーレイ、モ＝モニター、ほかはそれ以外）。
--  ・これから入る商品：手入力でサイズ区分「ブルーレイ」「モニター」を選んだ物は選んだ方。それ以外は Amazon のカテゴリ
--    （ブルーレイレコーダー・ブルーレイプレーヤー・ポータブルブルーレイプレーヤー＝ブルーレイ、ディスプレイ＝モニター、ほか＝それ以外）。
--    カテゴリがまだ取れていない間は、サイズ区分（拡張機能が Amazon のカテゴリから自動で入れた物）で仮に決め、取れたら決め直す。
--  ・work_stream（作業ラインの指定）がある商品はそれが先（今までと同じ）。
-- メーカー名では決めない。作業ライン・請求（work_stream・product_work_stream）はこの列で変えない。
-- 「手で選んだ」ことは shipping_category_by_hand に残す（拡張機能・管理画面でサイズ区分を人が選んだ時に true）。

alter table app.products add column if not exists shipping_category_by_hand boolean;
alter table app.products add column if not exists bid_kind text;
alter table app.products add column if not exists bid_kind_source text;
-- 反映した時にすでにあった商品の印（Codex指摘：日付で分けると、当日の反映前に登録された商品の区分が変わる）。
alter table app.products add column if not exists bid_kind_legacy boolean not null default false;
alter table app.products drop constraint if exists products_bid_kind_check;
alter table app.products add constraint products_bid_kind_check check (bid_kind is null or bid_kind in ('ブルーレイ', 'モニター', 'それ以外'));

create or replace function app.product_bid_kind(
  p_legacy boolean, p_work_stream app.work_stream, p_shipping_category text,
  p_by_hand boolean, p_category_name text, out kind text, out source text)
language plpgsql immutable set search_path to '' as $$
declare
  cat text := nullif(btrim(coalesce(p_category_name, '')), '');
  ship text := btrim(coalesce(p_shipping_category, ''));
begin
  if p_work_stream is not null then
    kind := case p_work_stream::text when 'ブルーレイ' then 'ブルーレイ' when 'テレビ' then 'モニター' else 'それ以外' end;
    source := '作業ラインの指定';
  elsif coalesce(p_legacy, false) then
    kind := case ship when 'ブ' then 'ブルーレイ' when 'モ' then 'モニター' else 'それ以外' end;
    source := '商品リストの区分';
  elsif coalesce(p_by_hand, false) and ship in ('ブ', 'モ') then
    kind := case ship when 'ブ' then 'ブルーレイ' else 'モニター' end;
    source := '手入力';
  elsif cat in ('ブルーレイレコーダー', 'ブルーレイプレーヤー', 'ポータブルブルーレイプレーヤー') then
    kind := 'ブルーレイ'; source := 'Amazonカテゴリ';
  elsif cat = 'ディスプレイ' then
    kind := 'モニター'; source := 'Amazonカテゴリ';
  elsif cat is not null then
    kind := 'それ以外'; source := 'Amazonカテゴリ';
  else
    kind := case ship when 'ブ' then 'ブルーレイ' when 'モ' then 'モニター' else 'それ以外' end;
    source := 'Amazonカテゴリ未取得（サイズ区分で仮）';
  end if;
end;
$$;

create or replace function app.set_product_bid_kind()
returns trigger language plpgsql set search_path to '' as $$
declare r record;
begin
  -- 「反映した時にすでにあった商品」の印は、この移行の中でだけ付ける。後から登録・変更で付け外しはできない。
  if tg_op = 'INSERT' then
    new.bid_kind_legacy := false;
  -- ログインした利用者（authenticated・anon）は設定を変えても付けられない（Codex指摘）。
  elsif current_user in ('authenticated', 'anon') or coalesce(current_setting('app.bid_kind_migrate', true), '') <> 'on' then
    new.bid_kind_legacy := old.bid_kind_legacy;
  end if;
  select * into r from app.product_bid_kind(new.bid_kind_legacy, new.work_stream, new.shipping_category,
    new.shipping_category_by_hand, new.amazon_category_name);
  new.bid_kind := r.kind;
  new.bid_kind_source := r.source;
  return new;
end;
$$;

drop trigger if exists products_set_bid_kind on app.products;
create trigger products_set_bid_kind
  before insert or update of work_stream, shipping_category, shipping_category_by_hand, amazon_category_name, bid_kind_legacy, bid_kind, bid_kind_source
  on app.products for each row execute function app.set_product_bid_kind();

revoke all on function app.product_bid_kind(boolean, app.work_stream, text, boolean, text) from public;
grant execute on function app.product_bid_kind(boolean, app.work_stream, text, boolean, text) to authenticated, service_role;
revoke all on function app.set_product_bid_kind() from public;

-- 今ある商品に入れる（前の区分のまま）。updated_at は変えない（触る時計のトリガーが普通に動いている時だけ止めて戻す。Codex指摘）。
do $$
declare was char;
begin
  select tgenabled into was from pg_trigger where tgrelid = 'app.products'::regclass and tgname = 'products_touch_updated_at';
  if was = 'O' then execute 'alter table app.products disable trigger products_touch_updated_at'; end if;
  perform set_config('app.bid_kind_migrate', 'on', true);
  update app.products p set bid_kind_legacy = true, bid_kind = r.kind, bid_kind_source = r.source
    from app.products q
    cross join lateral app.product_bid_kind(true, q.work_stream, q.shipping_category, q.shipping_category_by_hand, q.amazon_category_name) r
   where q.id = p.id;
  perform set_config('app.bid_kind_migrate', 'off', true);
  if was = 'O' then execute 'alter table app.products enable trigger products_touch_updated_at'; end if;
end $$;
