import test from 'node:test';import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {historyTime,readTrade,readStoreOrder,runYahooPaidDates,PAID_CHECK_MS} from '../../tools/fleamarket-extension/yahoo-paid-date.js';
const NOW=Date.parse('2026-12-29T23:50:00+09:00');
const PAID='支払い完了の連絡を行いました。',INFO='お届け情報、お支払い情報の連絡を行いました。';
const page=top=>'<script id="__NEXT_DATA__" type="application/json">'+JSON.stringify({props:{pageProps:{initialState:{top}}}})+'</script>';
const top=(id,history,extra={})=>({auctionId:id,type:'buyer',isRefunded:false,tradeInfo:{tradeHistory:history.map(([date,action])=>({date,action}))},bundle:{isBundled:false},...extra});
const bundle=(parent,...ids)=>({bundle:{isBundled:true,isParent:false,parentAuctionId:parent,bundleableItems:{items:ids.map(auctionId=>({auctionId}))}}});
const memory=(data={})=>({data,get:async k=>({[k]:data[k]}),set:async v=>{Object.assign(data,structuredClone(v));}});

test('履歴の日時：日本時間・年はいちばん近い過去',()=>{
 assert.equal(historyTime('12月29日 13時53分',NOW),'2026-12-29T13:53:00+09:00');
 assert.equal(historyTime('12月29日 2時33分',NOW),'2026-12-29T02:33:00+09:00');
 assert.equal(historyTime('12月31日 23時59分',Date.parse('2027-01-01T00:30:00+09:00')),'2026-12-31T23:59:00+09:00');
 assert.equal(historyTime('1月1日 0時10分',Date.parse('2027-01-01T00:30:00+09:00')),'2027-01-01T00:10:00+09:00');
 for(const bad of ['','12月29日','2月30日 1時0分','13月1日 1時0分','12月29日 25時00分',null])assert.equal(historyTime(bad,NOW),null);
});
test('支払い完了の行だけを支払い日にする（送料の連絡・情報の入力・発送では入れない）',()=>{
 const id='h1256974634';
 assert.deepEqual(readTrade(id,page(top(id,[['12月27日 13時27分','発送の連絡がありました。'],['12月27日 13時00分',PAID],['12月26日 11時07分','送料の連絡がありました。'],['12月26日 10時33分',INFO]])),NOW),{result:'paid',paidAt:'2026-12-27T13:00:00+09:00'});
 assert.deepEqual(readTrade(id,page(top(id,[['12月26日 11時07分','送料の連絡がありました。'],['12月26日 10時33分',INFO]])),NOW),{result:'unpaid'});
 assert.deepEqual(readTrade(id,page(top(id,[])),NOW),{result:'unpaid'});
});
test('別の商品・出品者側・読めない画面は使わない',()=>{
 const html=page(top('u1257586555',[['12月29日 13時53分',PAID]]));
 assert.equal(readTrade('u1257586556',html,NOW),null);
 assert.equal(readTrade('u1257586555',page(top('u1257586555',[['12月29日 13時53分',PAID]],{type:'seller'})),NOW),null);
 assert.equal(readTrade('u1257586555','<html>取引ナビにアクセスできません。</html>',NOW),null);
});
test('キャンセル・返金・日付の食い違いは決めつけない',()=>{
 const id='u1257586555',paid=['12月29日 13時53分',PAID];
 for(const [history,extra] of [[[paid],{isRefunded:true}],[[['12月29日 14時00分','取引がキャンセルされました。'],paid]],[[paid,['12月27日 1時00分',PAID]]],[[['きのう',PAID]]]])
  assert.deepEqual(readTrade(id,page(top(id,history,extra)),NOW),{result:'skipped'});
});
test('まとめて取引の2件目以降は代表を指す。組に入っていなければ使わない',()=>{
 const id='p1255309397',agreed=[['12月27日 14時02分','まとめて取引が承諾されました。']];
 assert.deepEqual(readTrade(id,page(top(id,agreed,bundle('r1255321526','r1255321526',id))),NOW),{result:'bundle',parentId:'r1255321526'});
 assert.deepEqual(readTrade(id,page(top(id,agreed,bundle('r1255321526','r1255321526'))),NOW),{result:'skipped'});
});
test('ストア：カードとPayPayだけ購入日時を使う',()=>{
 const order={auction_id:'g1257415243',order_time:'2026-12-23T22:40:19+09:00',order_status:5,is_cancel_won:false,pay:{pay_method_name:'PayPayクレジット',pay_action_time:'2026-12-24T19:58:00+09:00'}};
 assert.deepEqual(readStoreOrder('g1257415243',order,NOW),{result:'paid',paidAt:order.order_time});
 for(const change of [{pay:{pay_method_name:'銀行振込'}},{order_status:4},{is_cancel_won:true},{order_time:'2026-12-23'}])assert.deepEqual(readStoreOrder('g1257415243',{...order,...change},NOW),{result:'skipped'});
 assert.equal(readStoreOrder('g1257415244',order,NOW),null);
});

function fixture({ids,pages={},storage=memory(),accounts=[{enabled:true,site:'auctions',label:'ヤフオク1'}],record=()=>true}){
 const calls=[],urls=[];let clock=NOW;
 const deps={accounts,storage,now:()=>clock,sleep:async()=>{},rpc:async(name,args)=>{calls.push([name,args]);return name==='yahoo_payment_candidates'?ids:record(args);},
  fetchPage:async(url,options)=>{urls.push(url);assert.equal(options.credentials,'include');assert.equal(options.method,undefined);const u=new URL(url),hit=pages[u.searchParams.get('aid')||u.pathname.split('/').at(-1)];
   if(hit===undefined&&u.hostname.startsWith('contact.'))return {ok:true,status:200,url,text:async()=>'<html>取引ナビにアクセスできません。</html>'};
   if(hit===undefined)return {ok:false,status:404,url,json:async()=>({}),text:async()=>''};if(typeof hit==='number')return {ok:false,status:hit,url};if(hit===null)throw TypeError('Failed to fetch');
   return {ok:true,status:200,url,text:async()=>typeof hit==='string'?hit:'',json:async()=>hit};}};
 return {deps,calls,urls,storage,tick:ms=>{clock+=ms;},records:()=>calls.filter(([n])=>n==='yahoo_payment_record').map(([,a])=>[a.p_item_id,a.p_result,a.p_paid_at])};
}
test('支払い日が空の商品が無ければ、ヤフオクへつながない。1時間たつまで次も見ない',async()=>{
 const f=fixture({ids:[]});await runYahooPaidDates(f.deps);
 assert.deepEqual(f.urls,[]);assert.deepEqual(f.calls,[['yahoo_payment_candidates',{p_account_labels:['ヤフオク1']}]]);
 f.tick(30*60000);assert.equal(await runYahooPaidDates(f.deps),null);assert.equal(f.calls.length,1);
 f.tick(PAID_CHECK_MS-30*60000);await runYahooPaidDates(f.deps);assert.equal(f.calls.length,2);
});
test('ヤフオクの担当でないChromeでは動かない',async()=>{
 const f=fixture({ids:['u1257586555'],accounts:[{enabled:true,site:'mercari',label:'メルカリ2'},{enabled:false,site:'auctions',label:'ヤフオク2'}]});
 assert.equal(await runYahooPaidDates(f.deps),null);assert.deepEqual(f.calls,[]);
});
test('単品・まとめて取引・未払い・ストアをまとめて確かめ、代表は1回だけ開く',async()=>{
 const parent=page(top('r1255321526',[['12月29日 13時38分',PAID]],{bundle:{isBundled:true,isParent:true}}));
 const child=id=>page(top(id,[['12月27日 14時02分','まとめて取引が承諾されました。']],bundle('r1255321526','r1255321526','p1255309397','p1255309398')));
 const f=fixture({ids:['r1255321526','p1255309397','p1255309398','1257501776','g1257415243','x1111111111'],pages:{r1255321526:parent,p1255309397:child('p1255309397'),p1255309398:child('p1255309398'),
  1257501776:page(top('1257501776',[['12月28日 1時00分',INFO]])),g1257415243:{auction_id:'g1257415243',order_id:'kouga888-10043552',seller_id:'kouga888'},
  'kouga888-10043552':{auction_id:'g1257415243',order_time:'2026-12-23T22:40:19+09:00',order_status:5,pay:{pay_method_name:'PayPayクレジット'}}}});
 const status=await runYahooPaidDates(f.deps);
 assert.deepEqual(f.records(),[['r1255321526','paid','2026-12-29T13:38:00+09:00'],['p1255309397','paid','2026-12-29T13:38:00+09:00'],['p1255309398','paid','2026-12-29T13:38:00+09:00'],
  ['1257501776','unpaid',null],['g1257415243','paid','2026-12-23T22:40:19+09:00'],['x1111111111','unreadable',null]]);
 assert.equal(f.urls.filter(u=>u.includes('r1255321526')).length,1);assert.equal(status.checked,6);
});
test('ログイン切れ・通信の失敗では何も入れず、その回だけやめる',async()=>{
 const f=fixture({ids:['u1257586555','u1257586556'],pages:{u1257586555:null}});
 const status=await runYahooPaidDates(f.deps);assert.match(status.error,/ログイン切れ/);assert.equal(f.urls.length,1);assert.deepEqual(f.records(),[]);
 f.tick(PAID_CHECK_MS);await runYahooPaidDates(f.deps);assert.equal(f.urls.length,2);
});
test('混雑や拒否のときは6時間休む',async()=>{
 const f=fixture({ids:['u1257586555'],pages:{u1257586555:429}});await runYahooPaidDates(f.deps);
 f.tick(PAID_CHECK_MS*2);assert.equal(await runYahooPaidDates(f.deps),null);f.tick(5*3600000);await runYahooPaidDates(f.deps);assert.equal(f.urls.length,2);
});
test('見回りとつながっている：5分おきの確認から呼び、使うRPCは許可の一覧にある',async()=>{
 const [background,api]=await Promise.all(['background.js','api.js'].map(f=>readFile(new URL('../../tools/fleamarket-extension/'+f,import.meta.url),'utf8')));
 assert.match(background,/import \{runYahooPaidDates\} from '\.\/yahoo-paid-date\.js'/);assert.match(background,/a\.name==='fm:pulse'\)void checkYahooPaidDates\(\)/);
 for(const name of ['yahoo_payment_candidates','yahoo_payment_record'])assert.ok(api.includes("'"+name+"'"));
});
