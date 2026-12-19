-- 2026-12-19 ユーザー指示：Amazon のカテゴリと箱の大きさの取り直しを、月1回から週1回にする（夜中3時台・1晩最大240件）。
-- 6日12時間で対象にするのは、前の週と同じ夜に必ず回ってくるようにするため（7日ちょうどだと1晩ずれることがある）。
create or replace function app.amazon_category_refresh_targets(p_limit integer)
returns table(id uuid, asin text) language sql stable security definer set search_path to '' as $$
  select p.id, btrim(p.asin) from app.products p
   where p.is_active and coalesce(btrim(p.asin), '') ~ '^[A-Z0-9]{10}$'
     and (p.amazon_category_checked_at is null or p.amazon_category_checked_at < now() - interval '6 days 12 hours' or p.amazon_package_checked_at is null)
   order by (p.amazon_package_checked_at is null) desc, p.amazon_category_checked_at nulls first, p.product_no
   limit greatest(1, least(p_limit, 100))
$$;

-- 止まったときの知らせも、35日ではなく10日で出す（メルカリ側のカテゴリ一覧は月1回のまま）。
do $$
declare def text := pg_get_functiondef('app.check_category_health()'::regprocedure);
        old_wait text := 'p.amazon_category_checked_at < now() - interval ''35 days''';
        old_text text := 'Amazonのカテゴリの取り直し（月1回）';
begin
  if position('interval ''10 days''' in def) > 0 then return; end if;
  if position(old_wait in def) = 0 or position(old_text in def) = 0 then raise exception 'check_category_health changed'; end if;
  execute replace(replace(def, old_wait, 'p.amazon_category_checked_at < now() - interval ''10 days'''), old_text, 'Amazonのカテゴリ・大きさの取り直し（週1回）');
end $$;
