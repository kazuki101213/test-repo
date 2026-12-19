-- 2026-12-19 ユーザー指示：商品を登録する前の画面（拡張機能）でも、Amazon の区分（小型・標準・大型・特大型）を出す。
-- 登録前の商品の ASIN を「調べもの」として置き、大きさを読む関数（amazon-category-refresh）に先に読ませて、結果を画面へ返す。
-- 読んだ結果は7日間使い回す。商品リスト（products）は変えない。
create table if not exists app.amazon_size_lookups (
  id uuid primary key default gen_random_uuid(),
  asin text not null unique check (asin ~ '^[A-Z0-9]{10}$'),
  requested_at timestamptz not null default now(),
  checked_at timestamptz,
  length_mm integer, width_mm integer, height_mm integer, weight_g integer
);
alter table app.amazon_size_lookups enable row level security;
revoke all on app.amazon_size_lookups from public, anon, authenticated;

-- 画面から呼ぶ。{done:true, packageSize:{…}|null} か、読んでいる途中なら {done:false}。途中のあいだは同じ呼び方で待つ。
create or replace function app.amazon_size_lookup(p_asin text)
returns jsonb language plpgsql volatile security definer set search_path to '' as $$
declare l app.amazon_size_lookups; p app.products; n integer;
begin
  if coalesce(app."current_role"()::text, '') not in ('admin', 'purchaser') then
    raise exception '商品リストを登録できるアカウントでログインしてください。' using errcode = '42501';
  end if;
  if p_asin is null or p_asin !~ '^[A-Z0-9]{10}$' then raise exception 'ASINを確認してください。' using errcode = '22023'; end if;
  -- 商品リストにある商品は、読んである大きさをそのまま使う
  select * into p from app.products x
   where x.asin::text = p_asin and x.amazon_size_tier is not null order by x.amazon_package_checked_at desc nulls last limit 1;
  if found then
    return jsonb_build_object('done', true, 'packageSize', jsonb_build_object(
      'lengthMm', p.package_length_mm, 'widthMm', p.package_width_mm, 'heightMm', p.package_height_mm, 'weightG', p.package_weight_g));
  end if;
  select * into l from app.amazon_size_lookups x where x.asin = p_asin;
  if found and l.checked_at > now() - interval '7 days' then
    return jsonb_build_object('done', true, 'packageSize', case when l.length_mm is not null then jsonb_build_object(
      'lengthMm', l.length_mm, 'widthMm', l.width_mm, 'heightMm', l.height_mm, 'weightG', l.weight_g) end);
  end if;
  -- 読んでいる途中（1分以内）なら、もう一度は頼まない
  insert into app.amazon_size_lookups as x (asin) values (p_asin)
  on conflict (asin) do update set requested_at = now(), checked_at = null, length_mm = null, width_mm = null, height_mm = null, weight_g = null
    where x.checked_at is not null or x.requested_at < now() - interval '1 minute';
  get diagnostics n = row_count;
  if n > 0 then
    delete from app.amazon_size_lookups x where x.requested_at < now() - interval '30 days';
    begin
      perform app.request_amazon_category_refresh();
    exception when others then
      raise warning 'amazon size lookup: %', sqlerrm;  -- 呼べないときは「分からない」のまま。登録はできる
    end;
  end if;
  return jsonb_build_object('done', false);
end;
$$;
revoke all on function app.amazon_size_lookup(text) from public, anon;
grant execute on function app.amazon_size_lookup(text) to authenticated;

-- 登録前の調べもの（5分以内）を先に、その後に今までどおりの商品（週1回）
create or replace function app.amazon_category_refresh_targets(p_limit integer)
returns table(id uuid, asin text) language sql stable security definer set search_path to '' as $$
  select t.id, t.asin from (
    select l.id, l.asin, 0 pri, false checked, l.requested_at at, 0::bigint no from app.amazon_size_lookups l
     where l.checked_at is null and l.requested_at > now() - interval '5 minutes'
    union all
    select p.id, btrim(p.asin), 1, p.amazon_package_checked_at is not null, p.amazon_category_checked_at, p.product_no::bigint from app.products p
     where p.is_active and coalesce(btrim(p.asin), '') ~ '^[A-Z0-9]{10}$'
       and (p.amazon_category_checked_at is null or p.amazon_category_checked_at < now() - interval '6 days 12 hours' or p.amazon_package_checked_at is null)
  ) t
  order by t.pri, t.checked, t.at nulls first, t.no
  limit greatest(1, least(p_limit, 100))
$$;
revoke all on function app.amazon_category_refresh_targets(integer) from public, anon, authenticated;
grant execute on function app.amazon_category_refresh_targets(integer) to service_role;

-- 商品リストに無い id は、登録前の調べものの結果として残す
do $$
declare def text := pg_get_functiondef('app.save_amazon_package(uuid,integer,integer,integer,integer)'::regprocedure);
        old_line text := 'if not found then return false; end if;';
begin
  if position('amazon_size_lookups' in def) > 0 then return; end if;
  if position(old_line in def) = 0 then raise exception 'save_amazon_package changed'; end if;
  execute replace(def, old_line, 'if not found then
    update app.amazon_size_lookups set checked_at = now(),
      length_mm = case when complete then p_length_mm end, width_mm = case when complete then p_width_mm end,
      height_mm = case when complete then p_height_mm end, weight_g = case when complete then p_weight_g end
    where id = p_product;
    return found;
  end if;');
end $$;
