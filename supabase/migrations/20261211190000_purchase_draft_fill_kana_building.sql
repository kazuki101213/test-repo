-- 2026-12-11 ユーザー指示：ストアのお届け先ではフリガナが必須。建物名は「ビル、マンション名」の欄へ分けて入れる。
alter table app.purchase_draft_fill_staff add column if not exists last_kana text;
alter table app.purchase_draft_fill_staff add column if not exists first_kana text;
alter table app.purchase_draft_fill_staff add column if not exists building text;

update app.purchase_draft_fill_staff f set last_kana = v.lk, first_kana = v.fk, building = v.b
from (values ('AA','オサベ','カズキ','メルヴェイユ2番館204'), ('DD','クボタ','オサベ',null), ('HH','シンカワ','オサベ',null),
             ('II','クボタ','オサベ',null), ('LL','ドイ','オサベ',null), ('MM','マイニチガナツヤスミ','オサベ','駒ビル3-2')) as v(code, lk, fk, b),
     app.staff s
where s.code = v.code and s.id = f.staff_id;

create or replace function app.purchase_draft_fill_address(p_draft_id uuid, p_marketplace_item_id text)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
declare v_fix_last text; v_fix_first text; v_last_kana text; v_first_kana text; v_building text; v_main text; d record; v_name text; v_last text; v_first text; v_addr text; v_postal text; v_phone text; a record;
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
 -- 2026-12-11 ユーザー指定：担当者ごとに決めた氏名があれば、それを入れる
 select nullif(btrim(f.last_name),''), nullif(btrim(f.first_name),''), nullif(btrim(f.last_kana),''), nullif(btrim(f.first_kana),''), nullif(btrim(f.building),'')
   into v_fix_last, v_fix_first, v_last_kana, v_first_kana, v_building
   from app.purchase_draft_fill_staff f where f.staff_id = d.deliverer_id;
 if v_fix_last is not null then v_last := v_fix_last; v_first := v_fix_first; end if;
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
 -- 建物名は、住所の最後がその建物名のときだけ分ける（違えば分けずに全部を番地の欄へ）
 if v_building is not null and right(a.address_line, length(v_building)) = v_building and length(a.address_line) > length(v_building) then
   v_main := btrim(left(a.address_line, length(a.address_line) - length(v_building)));
 else
   v_building := null;
 end if;
 v_postal := nullif(regexp_replace(translate(coalesce(v_postal, substring(v_addr from '〒?([0-9０-９]{3}[-－ー]?[0-9０-９]{4})'),''),'０１２３４５６７８９','0123456789'),'[^0-9]','','g'),'');
 v_phone := nullif(regexp_replace(translate(coalesce(v_phone,''),'０１２３４５６７８９','0123456789'),'[^0-9]','','g'),'');
 return jsonb_build_object('result','ok',
   'last_name', v_last, 'first_name', v_first,
   'last_kana', v_last_kana, 'first_kana', v_first_kana,
   'address_main', v_main, 'building', v_building,
   'zip', case when v_postal ~ '^[0-9]{7}$' then v_postal end,
   'prefecture', a.prefecture, 'city', a.city, 'address', a.address_line,
   'phone', case when v_phone ~ '^[0-9]{10,11}$' then v_phone end);
end $function$;
