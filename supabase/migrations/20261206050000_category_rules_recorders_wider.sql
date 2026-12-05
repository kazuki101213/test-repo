-- 2026-12-06 見張りログ「[カテゴリ外の本体]」で、ブルーレイレコーダーの本体が「CD・DVD・ブルーレイ」(9879)に、
-- ブルーレイプレーヤーの本体が「生活家電 > その他」(878)に出品されているのが見つかった。
-- レコーダー・プレーヤーは本業の商品でなるべく速く通知したいので、テレビ・レコーダー系の決まりに足す。
-- また、決まりを変えたら、決まりで自動に結んだ対応（note が「自動（決まり：…）」の物）も追いかけて直す。手で入れた対応は変えない。
update app.amazon_mercari_category_rules
   set mercari_category_ids = array(select distinct unnest(mercari_category_ids || '{9879,878}'::integer[]) order by 1), updated_at = now()
 where path_like in ('%テレビ・レコーダー%', '%ブルーレイ%', '%DVD%');

create or replace function app.apply_amazon_mercari_category_rules()
returns integer language plpgsql security definer set search_path = '' as $$
declare added integer; changed integer;
begin
  update app.amazon_mercari_category_map m
     set mercari_category_ids = r.mercari_category_ids, updated_at = now()
    from app.amazon_mercari_category_rules r
   where m.note = '自動（決まり：' || r.path_like || '）'
     and m.mercari_category_ids is distinct from r.mercari_category_ids;
  get diagnostics changed = row_count;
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
  return added + changed;
end $$;
revoke all on function app.apply_amazon_mercari_category_rules() from public, anon, authenticated;

select app.apply_amazon_mercari_category_rules();
