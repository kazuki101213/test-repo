-- 2026-12-06 見張りログ「[カテゴリ外の本体]」で、ブルーレイレコーダーの本体が「CD・DVD・ブルーレイ」(9879)に、
-- ブルーレイプレーヤーの本体が「生活家電 > その他」(878)に出品されているのが見つかった。
-- レコーダー・プレーヤーは本業の商品でなるべく速く通知したいので、テレビ・レコーダー系の決まりに足す。
-- また、決まりを変えたら、決まりで自動に結んだ対応（auto 列が true の行）も追いかけて直す。手で入れた対応（auto=false）は変えない。
alter table app.amazon_mercari_category_map add column if not exists auto boolean not null default false;
update app.amazon_mercari_category_map set auto = true where note like '自動（決まり：%' and not auto;
update app.amazon_mercari_category_rules
   set mercari_category_ids = array(select distinct unnest(mercari_category_ids || '{9879,878}'::integer[]) order by 1), updated_at = now()
 where path_like in ('%テレビ・レコーダー%', '%ブルーレイ%', '%DVD%');

create or replace function app.apply_amazon_mercari_category_rules()
returns integer language plpgsql security definer set search_path = '' as $$
declare added integer; changed integer; removed integer;
begin
  -- 自動の行（auto=true）は、毎回「今の商品のカテゴリ」と「今いちばん優先の決まり」で計算し直す（決まりの文言・優先順位・中身の変更に追いつく）。
  create temp table if not exists category_rule_best(amazon_category_id text primary key, path text, path_like text, ids integer[]) on commit drop;
  truncate pg_temp.category_rule_best;
  insert into pg_temp.category_rule_best
  select c.amazon_category_id, c.path, r.path_like, r.mercari_category_ids
    from (select p.amazon_category_id, min(p.amazon_category_path) path from app.products p
           where p.is_active and p.amazon_category_id is not null and p.amazon_category_path is not null
           group by p.amazon_category_id) c
    cross join lateral (select x.path_like, x.mercari_category_ids from app.amazon_mercari_category_rules x
                         where c.path like x.path_like order by x.priority, x.id limit 1) r;
  update app.amazon_mercari_category_map m
     set mercari_category_ids = b.ids, note = '自動（決まり：' || b.path_like || '）', updated_at = now()
    from pg_temp.category_rule_best b
   where m.amazon_category_id = b.amazon_category_id and m.auto
     and (m.mercari_category_ids is distinct from b.ids or m.note is distinct from '自動（決まり：' || b.path_like || '）');
  get diagnostics changed = row_count;
  -- 当てはまる決まりが無くなった（または今の商品に無いカテゴリの）自動の行は消す（絞らずに検索する＝取りこぼさない側）
  delete from app.amazon_mercari_category_map m
   where m.auto and not exists (select 1 from pg_temp.category_rule_best b where b.amazon_category_id = m.amazon_category_id);
  get diagnostics removed = row_count;
  insert into app.amazon_mercari_category_map(amazon_category_id, amazon_category_path, mercari_category_ids, note, auto, updated_at)
  select b.amazon_category_id, b.path, b.ids, '自動（決まり：' || b.path_like || '）', true, now() from pg_temp.category_rule_best b
   where not exists (select 1 from app.amazon_mercari_category_map m where m.amazon_category_id = b.amazon_category_id)
  on conflict (amazon_category_id) do nothing;
  get diagnostics added = row_count;
  return added + changed + removed;
end $$;
revoke all on function app.apply_amazon_mercari_category_rules() from public, anon, authenticated;

select app.apply_amazon_mercari_category_rules();
