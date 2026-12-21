-- 2026-12-21 ユーザー指示：仕入れリストの仕入れ担当者は、いつも長部一輝（オーナー）になっていた。
-- 商品リストに載っている担当者を優先する。同じ商品（同じASIN）が長部一輝と石嶋俊紀の両方の商品リストにあるときは、
-- 買ったアカウントで決める（Browser 1・2・3 のアカウントは長部一輝）。商品リストに無いときもアカウントで決める。
-- 仕入れリストで手で選び直した担当者は、あとで商品が分かっても上書きしない。

-- 買ったアカウントごとの仕入れ担当者（Browser 1・2・3 の全アカウントは長部一輝）。
create table if not exists app.purchase_account_purchasers (
  account_label text primary key,
  staff_id uuid not null references app.staff(id),
  updated_at timestamptz not null default now()
);
alter table app.purchase_account_purchasers enable row level security;
drop policy if exists purchase_account_purchasers_admin_read on app.purchase_account_purchasers;
create policy purchase_account_purchasers_admin_read on app.purchase_account_purchasers
  for select to authenticated using (app.is_admin());
grant select on app.purchase_account_purchasers to authenticated;

insert into app.purchase_account_purchasers(account_label, staff_id)
select a.label, s.id
  from unnest(array['ヤフオク1','ヤフオク2','メルカリ1','メルカリ2','Yahoo!フリマ1','Yahoo!フリマ2','ラクマ1']) as a(label)
  -- 長部一輝（オーナー、AA）。同じ名前の使っていない担当者（NN）がいるので、名前ではなくオーナーの印で選ぶ。
  cross join lateral (select id from app.staff where is_owner and is_active order by code limit 1) s
on conflict (account_label) do nothing;

-- 手で選び直したかどうか（true なら自動で変えない）。
alter table app.marketplace_purchase_drafts add column if not exists purchaser_manual boolean not null default false;

-- 商品リストの担当者（同じ商品・同じASINの有効な担当者）を数える。1人ならその人、0人か2人以上ならアカウントで決める。
create or replace function app.purchase_draft_auto_purchaser(p_product_id uuid, p_asin text, p_account_label text, p_bundle_parent_id uuid default null)
returns uuid
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  v_asin text := nullif(btrim(coalesce((select p.asin::text from app.products p where p.id = p_product_id), p_asin, '')), '');
  owners uuid[];
  chosen uuid;
begin
  select array_agg(distinct p.owner_staff_id) into owners
    from app.products p join app.staff s on s.id = p.owner_staff_id and s.is_active
   where p.id = p_product_id or (v_asin is not null and btrim(p.asin::text) = v_asin);
  if cardinality(owners) = 1 then return owners[1]; end if;
  -- 商品リストに無い同梱の子は、親の担当者を引き継ぐ（従来どおり）。
  if coalesce(cardinality(owners), 0) = 0 and p_bundle_parent_id is not null then
    select d.purchaser_id into chosen from app.marketplace_purchase_drafts d where d.id = p_bundle_parent_id;
    if chosen is not null then return chosen; end if;
  end if;
  select a.staff_id into chosen
    from app.purchase_account_purchasers a join app.staff s on s.id = a.staff_id and s.is_active
   where a.account_label = p_account_label;
  if chosen is not null then return chosen; end if;
  select s.id into chosen from app.staff s where s.is_owner and s.is_active order by s.code limit 1;
  return chosen;
end;
$$;
revoke all on function app.purchase_draft_auto_purchaser(uuid, text, text, uuid) from public, anon, authenticated;

create or replace function app.inherit_purchase_draft_purchaser()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if tg_op = 'INSERT' then
    if new.purchaser_id is null then
      new.purchaser_id := app.purchase_draft_auto_purchaser(new.product_id, new.asin, new.account_label, new.bundle_parent_id);
    else
      new.purchaser_manual := true;
    end if;
    return new;
  end if;
  -- 画面などで担当者を選び直したら、以後は自動で変えない。
  if new.purchaser_id is distinct from old.purchaser_id then
    new.purchaser_manual := true;
    return new;
  end if;
  -- 商品が後から分かった（商品・ASINが変わった）ときは、手で選んでいない下書きだけ決め直す。
  if new.state = 'draft' and not new.purchaser_manual
     and (new.product_id is distinct from old.product_id or new.asin is distinct from old.asin) then
    new.purchaser_id := coalesce(app.purchase_draft_auto_purchaser(new.product_id, new.asin, new.account_label, new.bundle_parent_id), old.purchaser_id);
  end if;
  return new;
end;
$function$;

drop trigger if exists marketplace_purchase_drafts_inherit_purchaser on app.marketplace_purchase_drafts;
create trigger marketplace_purchase_drafts_inherit_purchaser
  before insert or update of product_id, asin, purchaser_id on app.marketplace_purchase_drafts
  for each row execute function app.inherit_purchase_draft_purchaser();
