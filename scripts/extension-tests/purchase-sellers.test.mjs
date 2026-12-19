import test from 'node:test';import assert from 'node:assert/strict';
import {parseSellerHtml,mercariSeller,collectFetchedSellers,collectMercariSellers} from '../../tools/fleamarket-extension/purchase-sellers.js';
const page=data=>'<script id="__NEXT_DATA__" type="application/json">'+JSON.stringify(data)+'</script>';
const yahoo=(id,seller)=>page({props:{pageProps:{initialState:{item:{detail:{item:{auctionId:id,seller}}}}}}});
const seller={aucUserId:'abc',displayName:'見本',rating:{summary:10,goodRating:'99.5%',ult:{goodPoint:10,badPoint:0}},isStore:false,isEkycVerified:true,location:{prefecture:'岐阜県'}};
const memory=()=>{const data={};return {data,get:async k=>Object.fromEntries([].concat(k).map(x=>[x,data[x]])),set:async v=>{Object.assign(data,v);}};};
test('ヤフオク：同じ商品IDのページだけから読む',()=>{
 const row=parseSellerHtml('auctions','x1234567890',yahoo('x1234567890',seller));
 assert.equal(row.id,'abc');assert.equal(row.ratingGoodPercent,99.5);assert.equal(row.prefecture,'岐阜県');
 assert.equal(parseSellerHtml('auctions','x1234567891',yahoo('x1234567890',seller)),null);
 assert.equal(parseSellerHtml('auctions','x1234567890','<html>混雑しています</html>'),null);
});
test('Yahoo!フリマ：おすすめ商品の出品者を拾わない',()=>{
 const html=page({props:{initialState:{itemsState:{items:{item:{id:'z123456789',seller:{id:'p1',nickname:'見本',rating:{total:5,goodRatio:100}}}}},recommend:{seller:{id:'p9'}}}}});
 assert.equal(parseSellerHtml('flea','z123456789',html).id,'p1');
 assert.equal(parseSellerHtml('flea','z999999999',html),null);
});
test('ラクマ：見出しの自分のショップではなく出品者の枠から読む',()=>{
 const id='0'.repeat(32),me='a'.repeat(32),them='b'.repeat(32);
 const html=`<a href="https://fril.jp/shop/${me}">自分</a> https://fril.jp/item/${id} <div class="row header-shopinfo shopinfo-area"><a href="https://fril.jp/shop/${them}"><p class="header-shopinfo__user-name">A&amp;B</p><i class="x icon_review_sun"></i><span>9</span><i class="icon_review_cloud"></i><span>1</span><i class="icon_review_rain"></i><span>0</span>`;
 const row=parseSellerHtml('rakuma',id,html);assert.equal(row.id,them);assert.equal(row.name,'A&B');assert.equal(row.ratingTotal,10);assert.equal(row.ratingGoodPercent,90);
});
test('メルカリ：名前にカンマがあっても読む・形が違えば読まない',()=>{
 const row=mercariSeller({id:'12',label:'a, b, 1,447件のレビュー, 5段階評価中4.5, 本人確認済',badges:[]});
 assert.equal(row.name,'a, b');assert.equal(row.ratingTotal,1447);assert.equal(row.ratingScore,4.5);assert.equal(row.identityVerified,true);
 assert.equal(mercariSeller({id:'12',label:'見本, 0件のレビュー'}).ratingScore,null);
 assert.equal(mercariSeller({id:'12',label:'別の形'}),null);
});
test('拒否されたら6時間休み、続きを取りに行かない',async()=>{
 const storage=memory(),calls=[];let fetched=0;
 const deps={storage,log:async()=>{},sleep:async()=>{},rpc:async(n,a)=>{calls.push(n);return n==='purchase_seller_claim'?['x1234567890','x1234567891']:true;},fetchPage:async()=>{fetched++;return {ok:false,status:429,text:async()=>''};}};
 assert.equal(await collectFetchedSellers('auctions',deps),0);assert.equal(fetched,1);
 await collectFetchedSellers('auctions',deps);assert.equal(fetched,1);assert.deepEqual(calls,['purchase_seller_claim']);
});
test('読めたものだけ控え、404は「ページなし」、読めないページは控えない',async()=>{
 const storage=memory(),saved=[];const pages={x1234567890:[200,yahoo('x1234567890',seller)],x1234567891:[404,''],x1234567892:[200,'<html></html>']};
 await collectFetchedSellers('auctions',{storage,log:async()=>{},sleep:async()=>{},rpc:async(n,a)=>{if(n==='purchase_seller_claim')return Object.keys(pages);saved.push([a.p_item_id,a.p_seller]);return true;},fetchPage:async url=>{const [status,body]=pages[url.split('/').at(-1)];return {ok:status===200,status,text:async()=>body};}});
 assert.deepEqual(saved.map(x=>x[0]),['x1234567890','x1234567891']);assert.deepEqual(saved[1][1],{missing:true});
});
function mercariFixture({stopAfter=Infinity,fail=false}={}){
 const open=new Map(),storage=memory();let next=1,created=0,max=0,checks=0;
 const tabs={get:async id=>{if(!open.has(id))throw Error('no tab');return open.get(id);},create:async o=>{created++;const t={id:next++,...o};open.set(t.id,t);max=Math.max(max,open.size);return t;},update:async(id,o)=>{Object.assign(open.get(id),o);return open.get(id);},remove:async id=>{open.delete(id);}};
 const saved=[];return {open,storage,saved,stats:()=>({created,max}),deps:{tabs,storage,log:async()=>{},sleep:async()=>{},shouldStop:async()=>checks++>=stopAfter,
  rpc:async(n,a)=>{if(n==='purchase_seller_claim')return ['m11111111111','m22222222222','m33333333333'];if(fail)throw Error('offline');saved.push(a.p_item_id);return true;},
  scripting:{executeScript:async({args})=>[{result:{state:'ok',id:'7',label:'見本, 3件のレビュー',badges:[]}}]}}};
}
test('メルカリ：タブは1つを使い回し、終わったら閉じる',async()=>{const f=mercariFixture();assert.equal(await collectMercariSellers(f.deps),3);assert.deepEqual(f.stats(),{created:1,max:1});assert.equal(f.open.size,0);assert.equal(f.storage.data.purchaseSellerTab,null);});
test('メルカリ：ほかの作業が始まったら途中でやめてタブを閉じる',async()=>{const f=mercariFixture({stopAfter:1});await collectMercariSellers(f.deps);assert.equal(f.saved.length,1);assert.equal(f.open.size,0);});
test('メルカリ：保存に失敗してもタブを閉じる',async()=>{const f=mercariFixture({fail:true});await assert.rejects(collectMercariSellers(f.deps));assert.equal(f.open.size,0);});
test('メルカリ：前回残った自分のタブだけ片付け、ユーザーが使っているタブは閉じない',async()=>{
 const f=mercariFixture({stopAfter:0});f.open.set(90,{id:90,url:'https://jp.mercari.com/item/m9',active:false});f.open.set(91,{id:91,url:'https://jp.mercari.com/mypage/purchases',active:false});
 f.storage.data.purchaseSellerTab={id:90,url:'https://jp.mercari.com/item/m9'};await collectMercariSellers(f.deps);assert.deepEqual([...f.open.keys()],[91]);
});
