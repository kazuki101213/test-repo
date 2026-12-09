-- 2026-12-10 ユーザー指示（ヤフオク2のまとめて取引 2554＋2530）：「承認するので、その後の発送のバーコードだけ生成してLINEに送ってください」。
-- まとめて取引（同じ箱）の商品は、代表の取引で配送コードを1つ発行し、LINEの発送依頼を1回だけ送る。
--  * app.delivery_line_bundles：同じ箱の組（相手の商品 → 代表の商品）。相手は1点まで（LINEは1回5通＝文1＋画像4）。
--  * 代表のLINE発送依頼に、相手の番号・SKU・全体写真を足す（写真：代表の全体、相手の全体、代表の型番＋配送コード）。
--  * 相手の商品は単独のLINE発送依頼を送らず（line_shipping_eligible）、単独の配送コードも発行しない（queue_packed_shipping_code）。
create table if not exists app.delivery_line_bundles (
  member_item_id uuid primary key references app.items(id) on delete cascade,
  primary_item_id uuid not null references app.items(id) on delete cascade,
  created_at timestamptz not null default now(),
  note text,
  check (member_item_id <> primary_item_id)
);
alter table app.delivery_line_bundles enable row level security;
revoke all on app.delivery_line_bundles from public, anon, authenticated;
-- LINE送信（service_role）が line_shipping_media / line_shipping_eligible の中で読む。
grant select on app.delivery_line_bundles to service_role;
-- 代表1つにつき相手は1点まで（LINEの5通の上限）。代表が別の組の相手になる・相手が別の組の代表になる連鎖は登録させない（Codex指摘）。
create unique index if not exists delivery_line_bundles_one_member on app.delivery_line_bundles(primary_item_id);
create or replace function app.check_delivery_line_bundle()
returns trigger language plpgsql set search_path = '' as $$
begin
  if exists(select 1 from app.delivery_line_bundles b where b.member_item_id = new.primary_item_id)
     or exists(select 1 from app.delivery_line_bundles b where b.primary_item_id = new.member_item_id) then
    raise exception 'まとめて取引の組が連鎖しています' using errcode = '23514';
  end if;
  return new;
end $$;
drop trigger if exists delivery_line_bundles_no_chain on app.delivery_line_bundles;
create trigger delivery_line_bundles_no_chain before insert or update on app.delivery_line_bundles
  for each row execute function app.check_delivery_line_bundle();
comment on table app.delivery_line_bundles is 'まとめて取引（同じ箱）の組。相手の商品の発送依頼・配送コードは代表の商品の分に含める（2026-12-10）。';

-- 1商品分の作り（今までの関数）はそのまま残し、名前を変えて中で使う。
do $$ begin
  if to_regprocedure('app.line_shipping_media_single(uuid)') is null then
    alter function app.line_shipping_media(uuid) rename to line_shipping_media_single;
  end if;
end $$;

create or replace function app.line_shipping_media(p_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select case
    when m.base is null then null
    when b.n = 0 then m.base
    -- 相手が2点以上・写真がそろわないときは送らない（準備待ちのまま）。
    when b.n > 1 or b.nf <> b.n or jsonb_array_length(coalesce(m.base->'photoPaths', '[]'::jsonb)) <> 2 then null
    else m.base || jsonb_build_object(
      'bundle', b.members,
      'photoPaths', jsonb_build_array(m.base->'photoPaths'->0) || b.fronts || jsonb_build_array(m.base->'photoPaths'->1))
  end
  from (select app.line_shipping_media_single(p_id) base) m
  left join lateral (
    select count(*) n, count(f.path) nf,
      jsonb_agg(jsonb_build_object('itemId', mi.id, 'serial', app.product_serial(mi.sku, mi.lot_seq), 'sku', mi.sku) order by mi.sku) members,
      jsonb_agg(to_jsonb(f.path) order by mi.sku) fronts
    from app.delivery_line_bundles bd
    join app.items mi on mi.id = bd.member_item_id
    left join app.delivery_line_preferences pref on pref.item_id = mi.id
    left join lateral (
      select coalesce(
        (select p.storage_path from app.item_photos p where p.id = pref.overview_photo_id and p.item_id = mi.id
           and coalesce(p.photo_kind, 'product') = 'product' and p.storage_path ~* '\.(jpe?g|png)$'),
        (select p.storage_path from app.item_photos p where p.item_id = mi.id
           and coalesce(p.photo_kind, 'product') = 'product' and p.storage_path ~* '\.(jpe?g|png)$'
         order by p.created_at, p.id limit 1)) path
    ) f on true
    where m.base is not null and bd.primary_item_id = (m.base->>'itemId')::uuid
  ) b on true
$$;
revoke all on function app.line_shipping_media(uuid) from public, anon, authenticated;
grant execute on function app.line_shipping_media(uuid) to service_role;
revoke all on function app.line_shipping_media_single(uuid) from public, anon, authenticated;
grant execute on function app.line_shipping_media_single(uuid) to service_role;

do $mig$
declare d text; old1 text; new1 text;
begin
  d := pg_get_functiondef('app.line_shipping_eligible(uuid)'::regprocedure);
  old1 := $o$and o.state<>'cancelled' and i.status='取引中'$o$;
  new1 := $o$and o.state<>'cancelled' and i.status='取引中'
   and not exists (select 1 from app.delivery_line_bundles bundle where bundle.member_item_id=i.id)$o$;
  if d not like '%delivery_line_bundles%' then
    if (length(d) - length(replace(d, old1, ''))) / length(old1) <> 1 then raise exception 'eligible: old1 not unique'; end if;
    execute replace(d, old1, new1);
  end if;

  d := pg_get_functiondef('app.queue_packed_shipping_code(uuid)'::regprocedure);
  old1 := $o$ select * into l from app.seller_listings where item_id=i.id and active;$o$;
  new1 := $o$ -- まとめて取引の相手の商品は、代表の取引で配送コードを発行する（単独では発行しない）。
 if exists(select 1 from app.delivery_line_bundles bundle where bundle.member_item_id=i.id) then return false; end if;
 select * into l from app.seller_listings where item_id=i.id and active;$o$;
  if d not like '%delivery_line_bundles%' then
    if (length(d) - length(replace(d, old1, ''))) / length(old1) <> 1 then raise exception 'queue: old1 not unique'; end if;
    execute replace(d, old1, new1);
  end if;
end
$mig$;
