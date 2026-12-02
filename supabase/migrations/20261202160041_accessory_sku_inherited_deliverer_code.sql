-- 2026-12-03 ユーザーの指摘（2533 リモコンのSKUに新川さんの記号HHが無い）。
-- 原因：付属品を納品担当者なしで登録すると、本体の納品担当者を引き継ぐ（items_zz_inherit_unassigned_accessory_deliverer）が、
--       SKUの担当者記号は登録時のまま（仕入担当者の記号だけ）だった。
-- 対策：
--   ①納品担当者を本体から引き継いだときは、SKUの担当者記号も「仕入担当者＋納品担当者」にする。
--   ②すでにそうなっている販売前の付属品（2459・2533・2564 のリモコン）のSKUを直す。前のSKUは別名（item_sku_aliases）に残る。

create or replace function app.inherit_unassigned_accessory_deliverer()
returns trigger language plpgsql security definer set search_path = '' as $$
declare parts text[]; purchaser_code text; deliverer_code text;
begin
  if new.is_accessory and new.parent_item_id is not null and new.deliverer_id is null then
    select p.deliverer_id into new.deliverer_id from app.items p
      where p.id=new.parent_item_id and not p.is_accessory;
    -- 引き継いだ納品担当者の記号をSKUにも入れる（仕入担当者の記号だけのSKUのとき）。
    if new.deliverer_id is not null then
      parts := regexp_match(coalesce(new.sku,''),'^([0-9]+[a-z]*)-([A-Z]{2})-([0-9]{8})-([0-9]+)$');
      select s.code into purchaser_code from app.staff s where s.id=new.purchaser_id;
      select s.code into deliverer_code from app.staff s where s.id=new.deliverer_id;
      if parts is not null and deliverer_code is not null and parts[2]=coalesce(purchaser_code,'') then
        new.sku := parts[1]||'-'||parts[2]||deliverer_code||'-'||parts[3]||'-'||parts[4];
      end if;
    end if;
  end if;
  return new;
end $$;

-- ② 既にずれている付属品のSKUを直す。
-- 付属品のSKUを書き換えると、ふだんは本体へ回す処理（items_redirect_accessory_shared_edits）が元のSKUに戻すため、
-- この3件を直す間だけ止める（同じトランザクションの中だけ）。
do $fix$
declare fixed integer;
begin
  execute 'alter table app.items disable trigger items_redirect_accessory_shared_edits';
  update app.items i
     set sku = fix.new_sku
    from (select a.id, m[1]||'-'||m[2]||d.code||'-'||m[3]||'-'||m[4] as new_sku
            from app.items a
            join app.staff d on d.id=a.deliverer_id
            join app.staff p on p.id=a.purchaser_id
            cross join lateral regexp_match(a.sku,'^([0-9]+[a-z]*)-([A-Z]{2})-([0-9]{8})-([0-9]+)$') m
           where a.is_accessory and m is not null and m[2]=p.code and d.code<>''
             and a.status <> '販売済') fix  -- 販売済み（2428・2435・2448）は過去の売上の記録と合わせるため、そのまま
   where i.id=fix.id;
  get diagnostics fixed = row_count;
  -- 2026-12-03 時点で対象は3件（2459・2533・2564 のリモコン）。想定より多ければ止める（Codex検証の指摘）。
  if fixed > 3 then raise exception '付属品SKUの修正対象が想定より多い：%件', fixed; end if;
  execute 'alter table app.items enable trigger items_redirect_accessory_shared_edits';
end
$fix$;
