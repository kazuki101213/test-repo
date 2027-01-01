-- 2027-01-01 ユーザー指示：ブルーレイとモニター以外の付属品を、メーカー公式の説明書で調べて商品リストの裏側に保存し、
-- ヤフオク入札の表のJ列「付属品」に出す。
--
-- products には列を足さず、商品1件に1行の別の表にする（商品リストの既存の値・並び・トリガーに触らないため）。
-- 中身は商品の情報なので、この移行には入れない（このリポジトリは公開されている）。本番には別に登録する。
--
-- 入札の表を作る側は、今の products の読み取りに次を足すだけで、行ごとの付属品が取れる：
--   select=…,product_box_contents(sheet_text)
-- 行が無い商品（ブルーレイ・モニター・まだ調べていない商品）は null が返るので、J列は空のままにする。
create or replace function app.box_contents_text(p_status text, p_accessories text[])
returns text language sql immutable parallel safe set search_path to '' as $$
  select case
    when p_status = 'not_found' then '未確認'
    when cardinality(p_accessories) = 0 then case when p_status = 'ok' then '付属品なし' else '未確認' end
    when p_status = 'partial' then pg_catalog.array_to_string(p_accessories, '、') || '（一部だけ確認）'
    else pg_catalog.array_to_string(p_accessories, '、')
  end
$$;

create table app.product_box_contents (
  product_id uuid primary key references app.products(id) on delete cascade,
  -- ok＝公式で確認／partial＝公式に一部だけ書かれている／not_found＝公式に見つからない
  status text not null check (status in ('ok', 'partial', 'not_found')),
  accessories text[] not null default '{}' check (array_position(accessories, null) is null),
  sheet_text text not null generated always as (app.box_contents_text(status, accessories)) stored,
  source_kind text,                 -- 取扱説明書・仕様ページなど。メーカー公式でない時は「正規代理店」
  source_title text,
  source_url text check (source_url ~ '^https?://'),
  variant_note text,                -- 版・色・セットの違い
  note text,
  checked_on date not null,
  updated_at timestamptz not null default now(),
  check (status = 'not_found' or source_url is not null),
  check (status <> 'not_found' or cardinality(accessories) = 0)
);
comment on table app.product_box_contents is
  '商品リストの付属品（新品の箱に入っていた物）。メーカー公式の説明書・仕様ページで調べた結果と出典';
comment on column app.product_box_contents.sheet_text is 'ヤフオク入札の表のJ列「付属品」に出す文';

alter table app.product_box_contents enable row level security;
revoke all on app.product_box_contents from public, anon, authenticated;
-- 読めるのは商品リスト（products）を読める人と同じ。画面からは書き換えない。
grant select on app.product_box_contents to authenticated, service_role;
create policy product_box_contents_select on app.product_box_contents
  for select to authenticated using (true);
