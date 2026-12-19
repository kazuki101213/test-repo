-- 2026-12-19：仕入れリストで選んだ仕入担当者。管理者だけが変えられ、まとめ買いを分けた行に引き継ぐ。
begin;
do $test$
declare aa uuid; dd uuid; owner_id uuid; parent_id uuid; child_id uuid; n int;
begin
 select id into aa from app.staff where code='AA';
 select id into dd from app.staff where code='DD';
 update app.staff set is_owner=true where id=aa and not exists(select 1 from app.staff where is_owner and is_active);
 select id into owner_id from app.staff where is_owner and is_active order by code limit 1;
 insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,cost_amount)
  values('メルカリ','mPURCHASER1','https://jp.mercari.com/item/mPURCHASER1','fixture','仕入担当者の確認',1000) returning id into parent_id;
 if (select purchaser_id from app.marketplace_purchase_drafts where id=parent_id) is distinct from owner_id then raise exception 'purchaser must start as the owner'; end if;

 perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=aa limit 1),true);
 set local role authenticated;
 update app.marketplace_purchase_drafts set purchaser_id=dd where id=parent_id and state='draft';
 get diagnostics n = row_count;
 if n<>1 then raise exception 'admin could not set the purchaser'; end if;
 reset role;

 insert into app.marketplace_purchase_drafts(marketplace,marketplace_item_id,marketplace_url,account_label,title,cost_amount,bundle_index,bundle_parent_id)
  values('メルカリ','mPURCHASER1','https://jp.mercari.com/item/mPURCHASER1','fixture','分けた商品',500,1,parent_id) returning id into child_id;
 if (select purchaser_id from app.marketplace_purchase_drafts where id=child_id) is distinct from dd then raise exception 'split row lost the purchaser'; end if;

 if exists(select 1 from app.profiles where staff_id=dd) then
  perform set_config('request.jwt.claim.sub',(select user_id::text from app.profiles where staff_id=dd limit 1),true);
  set local role authenticated;
  update app.marketplace_purchase_drafts set purchaser_id=aa where id=parent_id;
  get diagnostics n = row_count;
  reset role;
  if n<>0 then raise exception 'deliverer changed the purchaser'; end if;
 end if;
end $test$;
rollback;
