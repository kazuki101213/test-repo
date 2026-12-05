-- 2026-12-06 ユーザー指示「AmazonのカテゴリとMercariのカテゴリを紐付けて…1ヶ月に一回巡回するルール」。
-- Amazonのカテゴリは月1回取り直すので、新しいカテゴリが出るたびに手で紐付けなくて済むように、
-- 「Amazonのカテゴリの道筋 → メルカリのカテゴリ」の決まりをDBに置き、毎日の点検（09:30）で対応表に無いものを自動で結ぶ。
-- 決まりに当てはまらないものだけ、今までどおり管理者に知らせる（その商品は絞らずに検索される）。
-- 取りこぼさないことを優先して、メルカリの広いカテゴリ（上から1〜2段目）に結ぶ。
-- Amazonのカテゴリは商品の登録が間違っていることがある（例：レコーダーが「自転車のベル」）ので、
-- どの決まりにも「テレビ・オーディオ・カメラ」(3888) を必ず含める。

create table if not exists app.amazon_mercari_category_rules (
  id serial primary key,
  priority integer not null,
  path_like text not null unique,
  mercari_category_ids integer[] not null check (cardinality(mercari_category_ids) > 0 and 3888 = any(mercari_category_ids)),
  note text,
  updated_at timestamptz not null default now()
);
alter table app.amazon_mercari_category_rules enable row level security;
revoke all on app.amazon_mercari_category_rules from anon, authenticated;

-- 小さい priority ほど先に見る（細かい決まりを先に）。
insert into app.amazon_mercari_category_rules(priority, path_like, mercari_category_ids, note) values
  (10, '%テレビ・レコーダー%',              '{3888}',                   'テレビ・レコーダー・プレーヤー → テレビ・オーディオ・カメラ'),
  (11, '%ブルーレイ%',                      '{3888,7}',                 'ブルーレイ機器（外付けドライブを含む）'),
  (12, '%DVD%',                             '{3888}',                   'DVD機器'),
  (20, '家電＆カメラ > カテゴリー別 > 電池%', '{3888,1331,1139}',        '電池・充電器（電動自転車の充電器を含む）'),
  (21, '家電＆カメラ > カテゴリー別 > 携帯電話%', '{3888,100,79}',       'スマホ用の撮影・録音機材'),
  (29, '家電＆カメラ%',                     '{3888,79,841}',            'オーディオ・ヘッドホン・カメラ（楽器・PC周辺機器に出されることもある）'),
  (30, 'パソコン・周辺機器%',               '{7,3888,79}',              'パソコン・周辺機器'),
  (40, '楽器・音響機器%',                   '{79,3888,841}',            '楽器・音響機器'),
  (50, 'ゲーム%',                           '{76,3888,841}',            'ゲーム機の周辺機器'),
  (60, 'ビューティー%',                     '{6,4136,3888}',            '美容家電'),
  (70, 'ホーム＆キッチン%',                 '{4136,113,3888}',          '生活家電・キッチン家電'),
  (80, 'DIY・工具・ガーデン%',              '{5597,3888}',              '工具・測定器'),
  (90, 'スポーツ＆アウトドア%',             '{1164,1139,8,3675,3888}',  'GPS・サイクルコンピューターなど'),
  (100,'車＆バイク%',                       '{1318,1164,3888}',         'ETC・バイク用品'),
  (110,'文房具・オフィス用品%',             '{117,1151,7,3888}',        'レジ・デジタル文具'),
  (120,'ベビー＆マタニティ%',               '{3,3888}',                 'ベビー用品')
on conflict (path_like) do nothing;

-- 対応表に無いAmazonのカテゴリを、決まりで結ぶ。結んだ数を返す。手で入れた対応（note が「自動」で始まらない物）は変えない。
create or replace function app.apply_amazon_mercari_category_rules()
returns integer language plpgsql security definer set search_path = '' as $$
declare added integer;
begin
  insert into app.amazon_mercari_category_map(amazon_category_id, amazon_category_path, mercari_category_ids, note, updated_at)
  select c.amazon_category_id, c.path, r.mercari_category_ids, '自動（決まり：' || r.path_like || '）', now()
    from (select p.amazon_category_id, min(p.amazon_category_path) path from app.products p
           where p.is_active and p.amazon_category_id is not null and p.amazon_category_path is not null
           group by p.amazon_category_id) c
    cross join lateral (select x.path_like, x.mercari_category_ids from app.amazon_mercari_category_rules x
                         where c.path like x.path_like order by x.priority, x.id limit 1) r
   where not exists (select 1 from app.amazon_mercari_category_map m where m.amazon_category_id = c.amazon_category_id)
  on conflict (amazon_category_id) do nothing;
  get diagnostics added = row_count;
  return added;
end $$;
revoke all on function app.apply_amazon_mercari_category_rules() from public, anon, authenticated;

-- 毎日の点検で、知らせる前に決まりで結ぶ（決まりに当てはまらないものだけ知らせが出る）。
create or replace function app.check_category_health()
returns integer language plpgsql security definer set search_path = '' as $$
declare sent integer := 0; last_mercari timestamptz; stale integer; r record;
begin
  perform app.apply_amazon_mercari_category_rules();
  select max(refreshed_at) into last_mercari from app.mercari_categories;
  if last_mercari is not null and last_mercari < now() - interval '35 days' then
    if app.record_sale_notice(jsonb_build_array('category-health', 'mercari', last_mercari)::text, null,
      'メルカリのカテゴリの取り直し（月1回）が止まっています（最後 ' || to_char(last_mercari at time zone 'Asia/Tokyo', 'MM/DD') || '）') then sent := sent + 1; end if;
  end if;
  select count(*) into stale from app.products p
   where p.is_active and coalesce(btrim(p.asin), '') ~ '^[A-Z0-9]{10}$'
     and (p.amazon_category_checked_at is null or p.amazon_category_checked_at < now() - interval '35 days');
  if stale > 0 then
    if app.record_sale_notice(jsonb_build_array('category-health', 'amazon', to_char(now(), 'YYYY-IW'))::text, null,
      'Amazonのカテゴリの取り直し（月1回）が済んでいない商品が ' || stale || ' 件あります') then sent := sent + 1; end if;
  end if;
  for r in
    select p.amazon_category_id, min(p.amazon_category_path) path, count(*) n from app.products p
     where p.is_active and p.amazon_category_id is not null
       and not exists (select 1 from app.amazon_mercari_category_map m where m.amazon_category_id = p.amazon_category_id)
     group by p.amazon_category_id
  loop
    if app.record_sale_notice(jsonb_build_array('category-health', 'unmapped', r.amazon_category_id)::text, null,
      left('メルカリのカテゴリと紐付いていないAmazonのカテゴリがあります：' || coalesce(r.path, r.amazon_category_id) || '（' || r.n || '商品。絞らずに検索中）', 250)) then sent := sent + 1; end if;
  end loop;
  return sent;
end $$;
revoke all on function app.check_category_health() from public, anon, authenticated;

select app.apply_amazon_mercari_category_rules();
notify pgrst, 'reload schema';
