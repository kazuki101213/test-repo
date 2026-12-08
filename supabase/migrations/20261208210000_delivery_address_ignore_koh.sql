-- 2026-12-08 ユーザー指摘「なんでこれが納品担当者入ってないの？」
-- お届け先が「西大洲1338-1」、担当者の登録住所が「西大洲甲1338-1」のように、
-- 番地の直前の甲・乙・丙・丁（地番の区分）が片方にだけあると、同じ住所でも担当者が決まらなかった。
-- 番地まで一致する担当者がいないときだけ、甲乙丙丁を外して番地まで比べる（1b）。
-- 区分が片方の住所にだけあるときに限る。両方にあるときは今までどおり番地まで完全一致だけ（甲と乙の取り違えを防ぐ、Codex指摘）。住所は保存しない点は変わらない。
create or replace function app.match_delivery_staff(p_address text, p_name text)
returns uuid language plpgsql stable set search_path to '' as $$
declare
  v_target text := app.normalize_delivery_address(p_address);
  v_name text := btrim(regexp_replace(regexp_replace(normalize(coalesce(p_name,''), NFKC), '\s+', ' ', 'g'), '\s*(様|さま|殿)\s*$', ''));
  v_area text; v_num text; v_surname text; v_ids uuid[];
  v_loose text; v_has_mark boolean;
begin
  if v_target is null or length(v_target) < 8 then return null; end if;

  -- 1. 住所が番地まで一致
  select array_agg(distinct x.staff_id) into v_ids from app.delivery_staff_address_cores() x
    where length(x.core) >= 8 and position(x.core in v_target) > 0;
  if coalesce(array_length(v_ids,1),0) = 1 then return v_ids[1]; end if;
  if coalesce(array_length(v_ids,1),0) > 1 then return null; end if;

  -- 1b. 甲乙丙丁が片方の住所にだけある（両方にあるときは使わない）
  v_loose := regexp_replace(v_target, '([^0-9])[甲乙丙丁]+(?=[0-9])', '\1', 'g');
  v_has_mark := v_target ~ '[甲乙丙丁][0-9]';
  --     番地の切れ目まで一致すること（1338-1 が 1338-10 や 1338-1-5 に当たらないように、すぐ後ろが数字・「-数字」でない）。
  select array_agg(distinct y.staff_id) into v_ids from (
    select x.staff_id, l.c, position(l.c in v_loose) as pos
    from app.delivery_staff_address_cores() x
    cross join lateral (select regexp_replace(x.core, '([^0-9])[甲乙丙丁]+(?=[0-9])', '\1', 'g') as c) l
    where length(x.core) >= 8 and not (v_has_mark and x.core ~ '[甲乙丙丁][0-9]')
  ) y
  where y.pos > 0 and substr(v_loose, y.pos + length(y.c), 2) !~ '^-?[0-9]';
  if coalesce(array_length(v_ids,1),0) = 1 then return v_ids[1]; end if;
  if coalesce(array_length(v_ids,1),0) > 1 then return null; end if;

  v_area := substring(v_target from '^([^0-9]+)[0-9]');
  v_num := substring(v_target from '^[^0-9]+([0-9]+)');
  if v_area is null or length(v_area) < 5 then return null; end if;

  -- 2. 町名と番地の最初の数字が同じ
  select array_agg(distinct x.staff_id) into v_ids from app.delivery_staff_address_cores() x
    where x.area = v_area and x.num = v_num;
  if coalesce(array_length(v_ids,1),0) = 1 then return v_ids[1]; end if;

  -- 3. 町名が同じで、名字が一致（名前に区切りがあるときだけ）
  if position(' ' in v_name) = 0 then return null; end if;
  v_surname := split_part(v_name, ' ', 1);
  if v_surname = '' or length(v_surname) > 20 then return null; end if;
  select array_agg(distinct x.staff_id) into v_ids from app.delivery_staff_address_cores() x join app.staff s on s.id = x.staff_id
    where x.area = v_area and left(s.name, length(v_surname)) = v_surname;
  if coalesce(array_length(v_ids,1),0) = 1 then return v_ids[1]; end if;
  return null;
end $$;
