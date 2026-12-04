-- 2026-12-04 通知の「無視」ボタン：正しい署名なら商品IDを無視リストに入れる。署名違い・形の違う商品IDは入れない。
begin;
do $test$
declare secret bytea:=decode(repeat('ab',32),'hex'); sig text; failed boolean;
begin
 -- 検査用のDBには署名に使う extensions（pgcrypto）が無いので、そのときは入力の形と権限だけ確かめる（本番では署名まで確認済み）。
 failed:=false;
 begin perform public.watch_notice_ignore_item('m1; drop',repeat('a',64)); exception when others then failed:=sqlerrm like '%内容%'; end;
 if not failed then raise exception 'bad item id accepted'; end if;
 if has_table_privilege('anon','app.watch_ignored_items','select') or has_table_privilege('anon','app.watch_ignored_items','insert') then raise exception 'anon can touch list'; end if;
 if not has_function_privilege('anon','public.watch_notice_ignore_item(text,text)','execute') then raise exception 'button cannot call'; end if;
 if to_regnamespace('extensions') is null then return; end if;
 delete from app.watch_notice_keys;
 insert into app.watch_notice_keys(id,secret) values(1,secret);
 sig:=encode(extensions.hmac(convert_to('watch-ignore:v1:m12345678901','UTF8'),secret,'sha256'),'hex');
 if (public.watch_notice_ignore_item('m12345678901',sig)->>'ignored')<>'true' then raise exception 'not ignored'; end if;
 update app.watch_ignored_items set ignored_at=ignored_at-interval '1 hour' where item_id='m12345678901';
 perform public.watch_notice_ignore_item('m12345678901',sig);  -- 2回押しても1行。押した時刻は新しくなる（確認通知のため）
 if (select count(*) from app.watch_ignored_items where item_id='m12345678901')<>1 then raise exception 'duplicate row'; end if;
 if (select ignored_at from app.watch_ignored_items where item_id='m12345678901')<now()-interval '1 minute' then raise exception 'repress time not updated'; end if;
 failed:=false;
 begin perform public.watch_notice_ignore_item('m99999999999',sig); exception when others then failed:=sqlerrm like '%署名%'; end;
 if not failed then raise exception 'wrong signature accepted'; end if;
 failed:=false;
 begin perform public.watch_notice_ignore_item('m1; drop',sig); exception when others then failed:=sqlerrm like '%内容%'; end;
 if not failed then raise exception 'bad item id accepted'; end if;
 if has_table_privilege('anon','app.watch_ignored_items','select') or has_table_privilege('anon','app.watch_ignored_items','insert') then raise exception 'anon can touch list'; end if;
 if not has_function_privilege('anon','public.watch_notice_ignore_item(text,text)','execute') then raise exception 'button cannot call'; end if;
end $test$;
rollback;
