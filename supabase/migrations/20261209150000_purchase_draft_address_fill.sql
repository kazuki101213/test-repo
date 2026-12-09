-- 2026-12-09 ユーザー指示：ヤフオクで落札した商品が仕入れリストに来たら、納品担当者を選ぶと、
-- 担当者の住所が入った購入手続きの画面を開くURLを仕入れリストに出す。
-- 住所はURLに入れない。URLには仕入れリストのID（uuid）だけを入れ、拡張機能が開いた画面で
-- このRPCから住所を受け取って入力する。「確認する」は拡張機能では押さない（人が押す）。
-- 選べる担当者はユーザー指定の6人（コエル・石川さんは除く、2026-12-09）。

create table if not exists app.purchase_draft_fill_staff (
  staff_id uuid primary key references app.staff(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table app.purchase_draft_fill_staff enable row level security;
revoke all on app.purchase_draft_fill_staff from anon, authenticated;
grant select on app.purchase_draft_fill_staff to authenticated;
drop policy if exists purchase_draft_fill_staff_admin_read on app.purchase_draft_fill_staff;
create policy purchase_draft_fill_staff_admin_read on app.purchase_draft_fill_staff
  for select to authenticated using (app.is_admin());

-- AA 長部さん・DD 久保田ゆかりさん・II 久保田真由さん・LL 土井さん・HH 新川さん・MM 吉光さん
insert into app.purchase_draft_fill_staff(staff_id)
select id from app.staff where code in ('AA','DD','II','LL','HH','MM') and is_active
on conflict do nothing;

-- 住所の文字列を 都道府県／市区町村／それ以降 に分ける（ヤフオクの入力欄に合わせる）。
create or replace function app.split_jp_address(p_address text)
 returns table(prefecture text, city text, address_line text)
 language plpgsql
 immutable
 set search_path to ''
as $function$
declare v text := btrim(regexp_replace(coalesce(p_address,''), '[[:space:]　]+', ' ', 'g')); v_rest text;
begin
 v := regexp_replace(v, '^〒?[0-9０-９]{3}[-－ー]?[0-9０-９]{4} *', '');
 prefecture := substring(v from '^(東京都|北海道|京都府|大阪府|[^ ]{2,3}県)');
 v_rest := btrim(substr(v, coalesce(length(prefecture),0)+1));
 city := coalesce(
   substring(v_rest from '^([^ ]+?郡[^ ]{1,5}?[町村])'),
   substring(v_rest from '^([^ ]+?市[^ ]{1,4}?区)'),
   substring(v_rest from '^([^ ]+?[市区町村])'));
 address_line := btrim(substr(v_rest, coalesce(length(city),0)+1));
 return next;
end $function$;

-- 拡張機能が購入手続きの画面で呼ぶ。対象の仕入れリスト（ヤフオク・未反映・商品ID一致）の
-- 納品担当者の届け先だけを返す。
create or replace function app.purchase_draft_fill_address(p_draft_id uuid, p_marketplace_item_id text)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
declare d record; v_name text; v_last text; v_first text; v_addr text; v_postal text; v_phone text; a record;
begin
 if not(auth.uid() is not null and app.is_admin()) then raise exception '管理者認証が必要です'; end if;
 select pd.id, pd.marketplace, pd.marketplace_item_id, pd.state, pd.deliverer_id into d
   from app.marketplace_purchase_drafts pd where pd.id = p_draft_id;
 if d.id is null or d.state <> 'draft' then return jsonb_build_object('result','not_found'); end if;
 if d.marketplace <> 'ヤフオク' or d.marketplace_item_id is distinct from btrim(coalesce(p_marketplace_item_id,'')) then
   return jsonb_build_object('result','mismatch');
 end if;
 if d.deliverer_id is null or not exists(select 1 from app.purchase_draft_fill_staff f where f.staff_id = d.deliverer_id) then
   return jsonb_build_object('result','no_deliverer');
 end if;
 select regexp_replace(coalesce(nullif(btrim(s.display_name),''), s.name), '^[A-Z]{2} +', '') into v_name from app.staff s where s.id = d.deliverer_id;
 v_name := btrim(regexp_replace(v_name, '[[:space:]　]+', ' ', 'g'));
 if position(' ' in v_name) > 0 then
   v_last := split_part(v_name, ' ', 1); v_first := btrim(substr(v_name, length(v_last)+2));
 elsif v_name ~ '^(株式会社|有限会社|合同会社).+' then
   v_last := substring(v_name from '^(株式会社|有限会社|合同会社)'); v_first := substr(v_name, length(v_last)+1);
 else
   v_last := v_name; v_first := null;
 end if;
 select p.details->>'address', p.details->>'postal', p.details->>'phone' into v_addr, v_postal, v_phone
   from app.delivery_invoice_profiles p where p.staff_id = d.deliverer_id and nullif(btrim(p.details->>'address'),'') is not null;
 if v_addr is null then
   select sa.address into v_addr from app.staff_delivery_addresses sa where sa.staff_id = d.deliverer_id;
 end if;
 if nullif(btrim(v_addr),'') is null then return jsonb_build_object('result','no_address'); end if;
 select * into a from app.split_jp_address(v_addr);
 -- 都道府県・市区町村・番地のどれかが分けられない住所は入れない（Codex指摘）
 if a.prefecture is null or a.city is null or nullif(a.address_line,'') is null then
   return jsonb_build_object('result','bad_address');
 end if;
 v_postal := nullif(regexp_replace(translate(coalesce(v_postal, substring(v_addr from '〒?([0-9０-９]{3}[-－ー]?[0-9０-９]{4})'),''),'０１２３４５６７８９','0123456789'),'[^0-9]','','g'),'');
 v_phone := nullif(regexp_replace(translate(coalesce(v_phone,''),'０１２３４５６７８９','0123456789'),'[^0-9]','','g'),'');
 return jsonb_build_object('result','ok',
   'last_name', v_last, 'first_name', v_first,
   'zip', case when v_postal ~ '^[0-9]{7}$' then v_postal end,
   'prefecture', a.prefecture, 'city', a.city, 'address', a.address_line,
   'phone', case when v_phone ~ '^[0-9]{10,11}$' then v_phone end);
end $function$;

revoke all on function app.split_jp_address(text) from public, anon, authenticated;
revoke all on function app.purchase_draft_fill_address(uuid, text) from public, anon;
grant execute on function app.purchase_draft_fill_address(uuid, text) to authenticated;
