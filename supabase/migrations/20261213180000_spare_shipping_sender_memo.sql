-- 2026-12-13 ユーザー指示「長部から発送とか、誰かから誰に発送した時は、誰かから発送っていうのをつけてくれる？
-- メモに仕入れ担当者からのコメントに。例えばこれだったら『長部から発送。』とつけて」
-- ルール：予備の付属品を持っている人が納品担当者へ発送したとき（send_spare_shipping で追跡番号を送信したとき）、
-- 発送先の付属品の「仕入担当者からのコメント」（items.memo）に「〇〇から発送。」を足す。
-- ・〇〇は発送した人（spare_shipping_tasks.owner_staff_id）の名字。在籍中で名字が同じ人が他にいるときはフルネーム、
--   会社は会社名のまま。表示名が空なら登録名（空白が無いのでフルネーム）、それも無ければ担当者コード。
-- ・既にコメントがあれば消さずに改行して後ろに足す。同じ文言が既にあれば足さない。

create or replace function app.staff_sender_label(p_staff_id uuid)
returns text
language plpgsql
stable
security definer
set search_path to ''
as $$
declare s app.staff; v_name text; v_family text;
begin
  select * into s from app.staff where id=p_staff_id;
  if s.id is null then return null; end if;
  -- 表示名（先頭の担当者コードを除く）→ 登録名 → 担当者コードの順に使う（Codex 指摘：表示名が空の人がいる）。
  v_name:=btrim(regexp_replace(coalesce(s.display_name,''),'^'||coalesce(s.code,'')||'\s+',''));
  if v_name='' then v_name:=btrim(coalesce(s.name,'')); end if;
  if v_name='' then return s.code; end if;
  if coalesce(s.is_company,false) or v_name ~ '(株式会社|有限会社|合同会社)' then
    return regexp_replace(v_name,'\s+','','g');
  end if;
  -- 名字と名前の間に空白が無ければ区切れないので、そのまま使う。
  if v_name !~ '\s' then return v_name; end if;
  v_family:=split_part(regexp_replace(v_name,'\s+',' ','g'),' ',1);
  -- 在籍中の別の人に同じ名字の人がいればフルネーム。
  if exists(
    select 1 from app.staff o
    where o.id<>s.id and o.is_active and not coalesce(o.is_company,false)
      and coalesce(o.display_name,o.name,'') !~ '(株式会社|有限会社|合同会社)'
      and (
        -- 相手の名前に空白があれば、名字（最初の区切り）がぴったり同じときだけ（Codex 指摘：長部と長部田は別）。
        split_part(regexp_replace(coalesce(nullif(btrim(regexp_replace(coalesce(o.display_name,''),'^'||coalesce(o.code,'')||'\s+','')),''),btrim(coalesce(o.name,''))),'\s+',' ','g'),' ',1)=v_family
        and coalesce(nullif(btrim(regexp_replace(coalesce(o.display_name,''),'^'||coalesce(o.code,'')||'\s+','')),''),btrim(coalesce(o.name,''))) ~ '\s'
        -- 空白が無い名前は名字と名前の境目が分からないので、先頭が同じなら同じ名字とみる（間違えてもフルネームになるだけ）。
        or (coalesce(nullif(btrim(regexp_replace(coalesce(o.display_name,''),'^'||coalesce(o.code,'')||'\s+','')),''),btrim(coalesce(o.name,''))) !~ '\s'
            and coalesce(nullif(btrim(regexp_replace(coalesce(o.display_name,''),'^'||coalesce(o.code,'')||'\s+','')),''),btrim(coalesce(o.name,''))) like v_family||'%')
      )
  ) then
    return regexp_replace(v_name,'\s+','','g');
  end if;
  return v_family;
end $$;
revoke all on function app.staff_sender_label(uuid) from public, anon, authenticated;

create or replace function app.send_spare_shipping(p_task_id uuid, p_tracking_no text)
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare t app.spare_shipping_tasks; tracking text:=nullif(btrim(p_tracking_no),''); v_phrase text;
begin
  if auth.uid() is null or app.current_role() is null then
    raise exception 'ログインが必要です' using errcode='42501';
  end if;
  select * into t from app.spare_shipping_tasks where id=p_task_id for update;
  if t.id is null or (t.owner_staff_id is distinct from app.current_staff_id()
    and not (coalesce(app.is_admin(), false) and exists(
      select 1 from app.staff where id=app.current_staff_id() and code='AA' and is_active
    ))) then
    raise exception 'この発送依頼を送信する権限がありません' using errcode='42501';
  end if;
  if tracking is null or length(tracking)>200 then
    raise exception '追跡番号を1〜200文字で入力してください' using errcode='22023';
  end if;
  if t.sent_at is not null then
    if t.tracking_no=tracking then return; end if;
    raise exception 'この発送依頼は送信済みです' using errcode='22023';
  end if;
  if not exists(select 1 from app.items where id=t.item_id and deliverer_id=t.recipient_staff_id)
    or not exists(select 1 from app.spare_accessories where id=t.spare_id and used_for_item_id=t.item_id
      and owner_staff_id=t.owner_staff_id) then
    raise exception '担当者または予備の割当が変更されています。管理者に確認してください' using errcode='22023';
  end if;
  v_phrase:=nullif(app.staff_sender_label(t.owner_staff_id),'')||'から発送。';
  update app.items set tracking_no=tracking,
    memo=case
      when v_phrase is null or position(v_phrase in coalesce(memo,''))>0 then memo
      when nullif(btrim(coalesce(memo,'')),'') is null then v_phrase
      else memo||E'\n'||v_phrase end
  where id=t.accessory_item_id
    and is_accessory and lot_seq=t.lot_seq and deliverer_id=t.recipient_staff_id;
  if not found then raise exception '発送先の付属品が変更されています' using errcode='22023'; end if;
  update app.spare_shipping_tasks set tracking_no=tracking,sent_at=now() where id=t.id;
end $function$;
