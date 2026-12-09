-- 写真照合の特徴を残す表と、写真の版を返す関数：上書きで版が変わること、無い写真は返さないこと、権限
begin;
insert into storage.objects(bucket_id,name,metadata,version,updated_at)
 values('item-photos','T998772/a.jpg','{"eTag":"\"e1\""}','v1','2026-12-09 10:00:00+00'),
       ('invoice-receipts','T998772/a.jpg','{"eTag":"\"x\""}','vx',now());
do $$declare before text;after text;n int;begin
 select object_version into before from app.item_photo_object_versions(array['T998772/a.jpg','T998772/none.jpg']);
 select count(*) into n from app.item_photo_object_versions(array['T998772/a.jpg','T998772/none.jpg']);
 if n<>1 or before is null then raise exception 'version rows wrong: %',n;end if;
 update storage.objects set metadata='{"eTag":"\"e2\""}',version='v2',updated_at='2026-12-09 11:00:00+00' where bucket_id='item-photos' and name='T998772/a.jpg';
 select object_version into after from app.item_photo_object_versions(array['T998772/a.jpg']);
 if after=before then raise exception 'overwritten photo kept the same version';end if;
 select count(*) into n from app.item_photo_object_versions((select array_agg('p'||g) from generate_series(1,13) g));
 if n<>0 then raise exception 'more than 12 paths answered';end if;
 begin insert into app.item_photo_signatures(photo_key,ratio,pixels) values('k#1',1,array_fill(0::double precision,array[767])); raise exception 'short signature accepted';
 exception when check_violation then null;end;
 begin insert into app.item_photo_signatures(photo_key,ratio,pixels) values('k#1',1,array_fill(null::double precision,array[768])); raise exception 'null pixels accepted';
 exception when check_violation then null;end;
 insert into app.item_photo_signatures(photo_key,ratio,pixels) values('k#1',1.25,array_fill(0.5::double precision,array[768]));
 if has_function_privilege('authenticated','app.item_photo_object_versions(text[])','execute') or has_function_privilege('anon','app.item_photo_object_versions(text[])','execute') then raise exception 'clients can read photo versions';end if;
 if has_table_privilege('authenticated','app.item_photo_signatures','select') or has_table_privilege('anon','app.item_photo_signatures','select') then raise exception 'clients can read signatures';end if;
end $$;
rollback;
