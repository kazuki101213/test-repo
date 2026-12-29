-- 写真の小さい版：置き場所の決まり、登録できる人、未アップロード、アーカイブで外れること
begin;
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel,status)
 select 998771,(select id from app.staff where code='AA'),(select id from app.staff where code='DD'),current_date,'thumb fixture',1000,'メルカリ','メルカリ','出品中';
insert into app.item_photos(item_id,storage_path,photo_kind)
 select id,'T998771/a.jpg','product' from app.items where lot_seq=998771;

do $$declare photo uuid;begin
 select p.id into photo from app.item_photos p join app.items i on i.id=p.item_id where i.lot_seq=998771;
 if app.item_photo_thumb_path('T998771/a.jpg')<>'T998771/thumbs/a.jpg' then raise exception 'thumb path rule changed';end if;
 if app.item_photo_thumb_path('noslash.jpg') is not null then raise exception 'path without folder got a thumb';end if;
 -- Only the path made from the photo itself can be stored.
 begin
  update app.item_photos set thumb_path='other/thumbs/a.jpg' where id=photo;
  raise exception 'wrong thumb path accepted';
 exception when check_violation then null;end;
 update app.item_photos set thumb_path='T998771/thumbs/a.jpg' where id=photo;
 update app.item_photos set thumb_path=null where id=photo;
 -- Not uploaded yet: nothing is registered.
 if app.register_item_photo_thumb(photo) is not null then raise exception 'missing file was registered';end if;
 if (select thumb_path from app.item_photos where id=photo) is not null then raise exception 'missing file stored';end if;
end $$;

insert into storage.objects(bucket_id,name) values('item-photos','T998771/thumbs/a.jpg');

-- Another deliverer cannot register it.
set local request.jwt.claim.sub='33333333-3333-3333-3333-333333333333';
do $$declare photo uuid;begin
 select p.id into photo from app.item_photos p join app.items i on i.id=p.item_id where i.lot_seq=998771;
 begin perform app.register_item_photo_thumb(photo);raise exception 'other deliverer registered a thumb';
 exception when insufficient_privilege then null;end;
end $$;

-- The assigned deliverer can.
set local request.jwt.claim.sub='22222222-2222-2222-2222-222222222222';
do $$declare photo uuid;begin
 select p.id into photo from app.item_photos p join app.items i on i.id=p.item_id where i.lot_seq=998771;
 if app.register_item_photo_thumb(photo) is distinct from 'T998771/thumbs/a.jpg' then raise exception 'uploaded thumb was not registered';end if;
 if (select thumb_path from app.item_photos where id=photo)<>'T998771/thumbs/a.jpg' then raise exception 'thumb not stored';end if;
end $$;

-- Moving to Google Drive (app.item_photo_keep_days() after sale) removes the small version too.
set local request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';
do $$declare photo uuid;begin
 select p.id into photo from app.item_photos p join app.items i on i.id=p.item_id where i.lot_seq=998771;
 -- Skip workflow triggers: only the sold date matters to the archive rule.
 set local session_replication_role=replica;
 update app.items set status='販売済',sold_on=(now() at time zone 'Asia/Tokyo')::date-app.item_photo_keep_days(),sold_price=2000 where lot_seq=998771;
 update app.item_photos set drive_file_id='drive-fixture' where id=photo;
 if app.mark_item_photo_archived(photo) then raise exception 'archived before the kept days passed';end if;
 update app.items set sold_on=(now() at time zone 'Asia/Tokyo')::date-app.item_photo_keep_days()-1 where lot_seq=998771;
 set local session_replication_role=origin;
 if not app.mark_item_photo_archived(photo) then raise exception 'archive did not run';end if;
 if (select thumb_path from app.item_photos where id=photo) is not null then raise exception 'archived photo kept its thumb';end if;
 if app.register_item_photo_thumb(photo) is not null then raise exception 'archived photo got a thumb again';end if;
end $$;
rollback;
