-- 2026-12-13 予備の付属品を発送したら、付属品のコメントに「〇〇から発送。」を足す。fixtures は残さない。
begin;
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
do $test$
declare aa uuid; dd uuid; hh uuid; ii uuid; mm uuid; spare uuid; body uuid; accessory uuid; task uuid; result jsonb; v text;
begin
  select id into aa from app.staff where code='AA';
  select id into dd from app.staff where code='DD';
  select id into hh from app.staff where code='HH';
  select id into ii from app.staff where code='II';
  select id into mm from app.staff where code='MM';
  update app.staff set display_name='AA 長部 一輝', name='長部一輝' where id=aa;
  update app.staff set display_name='DD 久保田 ゆかり', name='久保田ゆかり', is_active=true where id=dd;
  update app.staff set display_name='II 久保田 真由', name='久保田真由', is_active=true where id=ii;
  update app.staff set display_name='HH 新川 水紀' where id=hh;
  if mm is not null then update app.staff set display_name='MM 株式会社 吉光' where id=mm; end if;

  -- 名前の決まり：名字。名字が同じ人がいればフルネーム。会社は会社名。
  if app.staff_sender_label(aa)<>'長部' then raise exception 'label AA: %',app.staff_sender_label(aa); end if;
  if app.staff_sender_label(dd)<>'久保田ゆかり' then raise exception 'label DD: %',app.staff_sender_label(dd); end if;
  -- 表示名が空なら登録名。
  update app.staff set display_name=null, name='和田知佳' where id=hh;
  if app.staff_sender_label(hh)<>'和田知佳' then raise exception 'label null display: %',app.staff_sender_label(hh); end if;
  update app.staff set display_name='HH 新川 水紀' where id=hh;
  -- 会社：表示名が空でも、空白入りでも会社名のまま（空白は除く）。
  update app.staff set display_name=null, name='株式会社グレイス', is_company=true where id=hh;
  if app.staff_sender_label(hh)<>'株式会社グレイス' then raise exception 'label company null: %',app.staff_sender_label(hh); end if;
  update app.staff set display_name='HH 株式会社 コエル', name='株式会社コエル', is_company=true where id=hh;
  if app.staff_sender_label(hh)<>'株式会社コエル' then raise exception 'label company space: %',app.staff_sender_label(hh); end if;
  -- 会社の語が無い会社（is_company）は、名字の重なりの相手に数えない。
  update app.staff set display_name='HH 長部 商店', name='長部商店', is_company=true where id=hh;
  if app.staff_sender_label(aa)<>'長部' then raise exception 'company counted as same family: %',app.staff_sender_label(aa); end if;
  -- 別の名字（長部田）は同じ名字に数えない。空白の無い名前（長部花子）は先頭が同じなら同じ名字とみる。
  update app.staff set display_name='HH 長部田 太郎', name='長部田太郎', is_company=false where id=hh;
  if app.staff_sender_label(aa)<>'長部' then raise exception 'prefix family counted: %',app.staff_sender_label(aa); end if;
  update app.staff set display_name=null, name='長部花子', is_company=false where id=hh;
  if app.staff_sender_label(aa)<>'長部一輝' then raise exception 'unspaced same family not counted: %',app.staff_sender_label(aa); end if;
  update app.staff set display_name='HH 新川 水紀', name='新川水紀', is_company=false where id=hh;
  if mm is not null and app.staff_sender_label(mm)<>'株式会社吉光' then raise exception 'label MM: %',app.staff_sender_label(mm); end if;

  insert into app.spare_accessories(owner_staff_id,title,cost_amount,purchased_at,marketplace,marketplace_item_id,usage_note)
  values(aa,'sender memo remote',500,'2026-11-15','ヤフオク','sender-memo-spare','2498') returning id into spare;
  set local role authenticated;
  result:=app.register_item_with_spare(jsonb_build_object('lot_seq',899994,'purchaser_id',aa,'deliverer_id',hh,
    'purchased_at','2026-12-07','title','sender memo body','cost_amount',5000,'marketplace','メルカリ',
    'sales_channel','FBA','work_stream','ブルーレイ'),spare);
  body:=(result->>'id')::uuid;
  select id into strict accessory from app.items where parent_item_id=body;
  select id into strict task from app.spare_shipping_tasks where spare_id=spare;
  update app.items set memo='利用記録:2498' where id=accessory;

  perform app.send_spare_shipping(task,'sender-memo-tracking');
  select memo into v from app.items where id=accessory;
  if v<>E'利用記録:2498\n長部から発送。' then raise exception 'memo after send: %',v; end if;
  if exists(select 1 from app.items where id=body and coalesce(memo,'') like '%から発送%')
  then raise exception 'body memo was changed'; end if;

  -- 同じ追跡番号で送り直しても二重に足さない。
  perform app.send_spare_shipping(task,'sender-memo-tracking');
  select memo into v from app.items where id=accessory;
  if v<>E'利用記録:2498\n長部から発送。' then raise exception 'memo duplicated: %',v; end if;
end $test$;
rollback;
