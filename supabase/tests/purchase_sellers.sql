-- 2026-12-19：仕入れ先（出品者）の控え。管理者だけが読み書きでき、同じサイトを続けて渡さない。
begin;
do $test$
declare got jsonb; n int;
begin
 insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,cost_amount,purchased_at) values
  ('ヤフオク','x1300000991','https://auctions.yahoo.co.jp/jp/auction/x1300000991','fixture','控えの確認1',1000,'2099-01-03'),
  ('メルカリ','m13000000992','https://jp.mercari.com/item/m13000000992','fixture','控えの確認2',1000,'2099-01-03'),
  ('メルカリ','z130000993','https://jp.mercari.com/item/z130000993','fixture','サイト名と違うID',1000,'2099-01-03'),
  ('メルカリ','2JaceUsPBCsPs8Ax8Rpptg','https://mercari-shops.com/orders/2JaceUsPBCsPs8Ax8Rpptg','メルカリ2','Shopsの注文',1000,'2099-01-03'),
  ('ラクマ','926101473','https://item.fril.jp/3713a6643c66db11d75ee7c01f0553fc','fixture','番号だけのラクマ',1000,'2099-01-03'),
  ('楽天','305571-20251110-0487336813','https://www.rakuten.co.jp/','fixture','楽天の注文',1000,'2099-01-03');
 if (select count(*) from app.purchase_seller_sources() where (site,marketplace_item_id) in (('auctions','x1300000991'),('mercari','m13000000992'),('flea','z130000993')))<>3 then raise exception 'ids were not sorted by site'; end if;
 if (select count(*) from app.purchase_seller_sources() where (site,marketplace_item_id) in (('mercari_shops','2JaceUsPBCsPs8Ax8Rpptg'),('rakuma','3713a6643c66db11d75ee7c01f0553fc'),('rakuten','305571-20251110-0487336813')))<>3 then raise exception 'shops, rakuma url or rakuten was not found'; end if;

 perform set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111',true);
 set local role authenticated;
 got := app.purchase_seller_claim('auctions',15);
 if not got ? 'x1300000991' then raise exception 'new purchase was not claimed: %',got; end if;
 if jsonb_array_length(app.purchase_seller_claim('auctions',15))<>0 then raise exception 'the same site was claimed again at once'; end if;
 if not app.purchase_seller_record('auctions','x1300000991','{"id":"abc","name":"見本","ratingTotal":10,"ratingGoodPercent":99.5,"identityVerified":true,"prefecture":"岐阜県","details":{"ratingBad":0}}') then raise exception 'seller was not stored'; end if;
 if app.purchase_seller_record('auctions','x1300000991','{"id":"other"}') then raise exception 'a stored seller was overwritten'; end if;
 if app.purchase_seller_record('mercari','m13000000992','{"id":"1"}') then raise exception 'an unclaimed row was stored'; end if;
 if (select seller_id||seller_name||prefecture from app.purchase_sellers where marketplace_item_id='x1300000991')<>'abc見本岐阜県' then raise exception 'stored values differ'; end if;
 if app.purchase_seller_claim('mercari_shops',8,'mercari-1') ? '2JaceUsPBCsPs8Ax8Rpptg' then raise exception 'another account got the shops order'; end if;
 if not app.purchase_seller_claim('mercari_shops',8,'mercari-2') ? '2JaceUsPBCsPs8Ax8Rpptg' then raise exception 'the buying account did not get the shops order'; end if;
 if not app.purchase_seller_claim('rakuten',12) ? '305571-20251110-0487336813' then raise exception 'rakuten was not claimed'; end if;
 if not app.purchase_seller_record('mercari_shops','2JaceUsPBCsPs8Ax8Rpptg','{"id":"DM3299pfLZaBz2ymD2eKrf","name":"見本ストア","isStore":true}') then raise exception 'shops seller was not stored'; end if;
 begin
  update app.purchase_sellers set seller_id='x';
  raise exception 'direct update was allowed';
 exception when insufficient_privilege then null; end;

 perform set_config('request.jwt.claim.sub','22222222-2222-2222-2222-222222222222',true);
 select count(*) into n from app.purchase_sellers;
 if n<>0 then raise exception 'deliverer can read sellers'; end if;
 begin
  perform app.purchase_seller_claim('flea',1);
  raise exception 'deliverer claimed';
 exception when others then if sqlerrm='deliverer claimed' then raise; end if; end;
 reset role;
end $test$;
rollback;
