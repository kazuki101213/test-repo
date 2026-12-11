-- 2026-12-11 ユーザー指示：ヤフオクの購入手続きに入れる「氏名」を担当者ごとに決める。
-- 姓・名の欄があればそれを使い、空なら今までどおりスタッフ名から分ける。
alter table app.purchase_draft_fill_staff add column if not exists last_name text;
alter table app.purchase_draft_fill_staff add column if not exists first_name text;

update app.purchase_draft_fill_staff f set last_name = v.l, first_name = v.f
from (values ('AA','長部','一輝'), ('DD','久保田','長部'), ('HH','新川','長部'),
             ('II','久保田','おさべ'), ('LL','土井','長部'), ('MM','毎日が夏休み','長部')) as v(code, l, f),
     app.staff s
where s.code = v.code and s.id = f.staff_id;

create or replace function app.purchase_draft_fill_address(p_draft_id uuid, p_marketplace_item_id text)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
declare v_fix_last text; v_fix_first text; d record; v_name text; v_last text; v_first text; v_addr text; v_postal text; v_phone text; a record;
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
 select nullif(btrim(f.last_name),''), nullif(btrim(f.first_name),'') into v_fix_last, v_fix_first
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
 v_postal := nullif(regexp_replace(translate(coalesce(v_postal, substring(v_addr from '〒?([0-9０-９]{3}[-－ー]?[0-9０-９]{4})'),''),'０１２３４５６７８９','0123456789'),'[^0-9]','','g'),'');
 v_phone := nullif(regexp_replace(translate(coalesce(v_phone,''),'０１２３４５６７８９','0123456789'),'[^0-9]','','g'),'');
 return jsonb_build_object('result','ok',
   'last_name', v_last, 'first_name', v_first,
   'zip', case when v_postal ~ '^[0-9]{7}$' then v_postal end,
   'prefecture', a.prefecture, 'city', a.city, 'address', a.address_line,
   'phone', case when v_phone ~ '^[0-9]{10,11}$' then v_phone end);
end $function$;
