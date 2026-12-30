import test from 'node:test';import assert from 'node:assert/strict';
import {jstMonth,readList,readDetail,runYahooAucpay,AUCPAY_CHECK_MS} from '../../tools/fleamarket-extension/yahoo-aucpay.js';
const NOW=Date.parse('2026-12-30T18:30:00+09:00');
const row=(sid,id,yen,bundle=false)=>`<tr> <td> <h2><a href="https://page.auctions.yahoo.co.jp/jp/auction/${id}">テスト機</a></h2> <p class="info2">商品ID：${id}${bundle?'（まとめ買い）':''}</p> </td> <td>${yen}<span>円</span></td> <td> <p class="decNotice u-fontSize14"> 受取連絡待ち </p> <p> <button class="elBtn">受取連絡</button> </p> </td> <td><a class="elBtn" href="https://aucpay.yahoo.co.jp/detail-front/PaymentDetailItem?_settle_id=${sid}&amp;_menu=1&amp;_indication=202612&amp;_page=1"><span>明細</span></a></td> </tr>`;
const list=(rows,next=null)=>`<html><head><title>支払い一覧 - Yahoo!かんたん決済</title></head><body><table><tr><th>商品</th></tr>${rows.join('')}</table>${next?`<ul><li class="current">1</li><li><a href="?_page=${next}&amp;_menu=1&amp;_indication=202612">${next}</a></li><li class="pageRight"><a href="?_page=${next}&amp;_menu=1&amp;_indication=202612">次へ</a></li></ul>`:''}</body></html>`;
const dl=(k,v)=>`<li><dl><dt>${k}</dt><dd>${v}</dd></dl></li>`;
function detail({coupon=null,sid='26123021959226',site='落札：',siteName='Yahoo!オークション',id='w1257550264',bundle=false,price=['落札金額：','6,450円'],method=['クレジットカード','<br><span>American Express 下4けた 9911<br>一括払い</span>'],date='2026/12/30 18:12',extra=''}={}){
 return `<html><head><title>支払い明細 - Yahoo!かんたん決済</title></head><body><h2>商品情報</h2><div><dl><dt>${site}</dt><dd>${siteName}</dd><dt>商品ID：</dt><dd>${id}${bundle?'（まとめ買い）':''}</dd>${extra}<dt>出品者：</dt><dd><div>テスト</div></dd></dl></div>
 <h2>取り扱い情報</h2><ul>${dl('取扱日：',date)}${dl('状態：',' 受取連絡待ち <button class="elBtn">受取連絡</button> ')}${dl('決済ID：',sid)}</ul>
 <h2>支払い金額</h2><ul>${dl(price[0],price[1])}${dl('送料：','910円')}${dl('支払金額：','7,360円')}${coupon?`<li><p><span>クーポン利用：</span><span>${coupon}</span></p><div>開閉</div></li>`:dl('クーポン利用：','0円')}${dl('手数料：',' 0円 ')}${dl('支払金額合計：','7,360円')}</ul>
 <div><h2>支払い方法</h2><ul><li><dl><dt>${method[0]}</dt><dd>${method[1]}</dd></dl></li></ul></div></body></html>`;
}
const memory=(data={})=>({data,get:async k=>({[k]:data[k]}),set:async v=>{Object.assign(data,structuredClone(v));}});
const encode=html=>{const bytes=Buffer.from(html,'utf8');return {ok:true,status:200,headers:{get:()=>'text/html; charset=UTF-8'},arrayBuffer:async()=>bytes};};

test('日本時間の年月',()=>{
 assert.equal(jstMonth(NOW),'202612');
 assert.equal(jstMonth(Date.parse('2026-12-31T23:30:00+09:00')),'202612');
 assert.equal(jstMonth(Date.parse('2027-01-01T00:10:00+09:00')),'202701');
 assert.equal(jstMonth(Date.parse('2027-01-02T00:10:00+09:00'),1),'202612');
});
test('一覧：決済ID・商品ID・まとめ買い・次のページ',()=>{
 const got=readList(list([row('26123021959226','w1257550264','7,360'),row('26122921743028','z758392580','11,700'),row('26122900000003','s1257903181','3,100',true)],2));
 assert.deepEqual(got.rows,[{settleId:'26123021959226',itemId:'w1257550264',bundled:false},{settleId:'26122921743028',itemId:'z758392580',bundled:false},{settleId:'26122900000003',itemId:'s1257903181',bundled:true}]);
 assert.equal(got.next,true);
 assert.equal(readList(list([row('26123021959226','w1257550264','7,360')]),1).next,false);
 assert.equal(readList(list([],12),1).next,false); // 2ページ目への道でなければ次は無い
 assert.equal(readList('<html><title>ログイン - Yahoo! JAPAN</title></html>'),null);
});
test('明細：ヤフオクのカード払い',()=>{
 assert.deepEqual(readDetail(detail(),'26123021959226'),{settle_id:'26123021959226',marketplace:'ヤフオク',item_id:'w1257550264',bundled:false,quantity:null,
  handled_at:'2026-12-30T18:12:00+09:00',item_amount:6450,shipping_amount:910,coupon_amount:0,fee_amount:0,total_amount:7360,
  method:'card',card_brand:'American Express',card_last4:'9911',method_label:'クレジットカード American Express 下4桁9911',status:'受取連絡待ち'});
});
test('明細：PayPayカード・PayPayクレジット・残高・Yahoo!フリマ・まとめ買い',()=>{
 const paypay=readDetail(detail({method:['PayPayカード','<br><span>Visa 下4けた 1234<br>一括払い</span>']}),'26123021959226');
 assert.deepEqual([paypay.method,paypay.card_brand,paypay.card_last4,paypay.method_label],['card','Visa','1234','PayPayカード Visa 下4桁1234']);
 const credit=readDetail(detail({site:'購入：',siteName:'Yahoo!フリマ',id:'z758392580',price:['販売価格：','11,700円'],method:['PayPayクレジット','※詳細はPayPayアプリをご確認ください。']}),'26123021959226');
 assert.deepEqual([credit.marketplace,credit.item_id,credit.item_amount,credit.method,credit.card_last4,credit.method_label],['ヤフフリ','z758392580',11700,'other',null,'PayPayクレジット']);
 assert.equal(readDetail(detail({method:['PayPay残高','']}),'26123021959226').method,'balance');
 const bundle=readDetail(detail({id:'s1257903181',bundle:true,price:['落札合計金額：','3,100円'],extra:'<dt>落札数量：</dt><dd>2個</dd>'}),'26123021959226');
 assert.deepEqual([bundle.item_id,bundle.bundled,bundle.quantity,bundle.item_amount],['s1257903181',true,2,3100]);
});
test('明細：クーポンを使った明細（開閉する欄）',()=>{
 assert.equal(readDetail(detail({coupon:'-1,500円'}),'26123021959226').coupon_amount,1500);
 assert.equal(readDetail(detail(),'26123021959226').coupon_amount,0);
});
test('明細：別の決済・読めない画面は使わない。ヤフオクとYahoo!フリマ以外は飛ばす',()=>{
 assert.equal(readDetail(detail(),'26123021959227'),null);
 assert.equal(readDetail('<html><title>ログイン</title></html>','26123021959226'),null);
 assert.equal(readDetail(detail({date:'2026/02/30 10:00'}),'26123021959226'),null);
 assert.deepEqual(readDetail(detail({site:'購入：',siteName:'Yahoo!ショッピング'}),'26123021959226'),{skip:true});
});

function setup({pages,details,known=[],accounts=[{enabled:true,site:'auctions',label:'ヤフオク1'}],redirect=null}){
 const calls=[],fetched=[];
 const rpc=async(name,args)=>{calls.push([name,structuredClone(args)]);if(name==='yahoo_aucpay_known')return args.p_settle_ids.filter(id=>known.includes(id));return true;};
 const fetchPage=async url=>{fetched.push(url);if(redirect&&url.includes(redirect))return {...encode(''),url:'https://login.yahoo.co.jp/config/login?.src=auc'};
  const u=new URL(url);const html=u.pathname.endsWith('PaymentDetailList')?pages[u.searchParams.get('_indication')+':'+u.searchParams.get('_page')]:details[u.searchParams.get('_settle_id')];
  return {...encode(html??''),url};};
 return {calls,fetched,args:{accounts,rpc,storage:memory(),log:async()=>{},fetchPage,sleep:async()=>{},now:()=>NOW}};
}
test('まだ控えていない決済だけ明細を読み、控えに送る',async()=>{
 const t=setup({pages:{'202612:1':list([row('26123000000001','w1257550264','7,360'),row('26123000000002','x1257613165','4,000')])},
  details:{'26123000000001':detail({sid:'26123000000001'})},known:['26123000000002']});
 const status=await runYahooAucpay(t.args);
 assert.equal(status.recorded,1);assert.equal(status.error,null);
 assert.deepEqual(t.fetched.map(u=>new URL(u).pathname.split('/').pop()),['PaymentDetailList','PaymentDetailItem']);
 const rec=t.calls.find(([n])=>n==='yahoo_aucpay_record')[1].p;
 assert.equal(rec.account_label,'ヤフオク1');assert.equal(rec.settle_id,'26123000000001');assert.equal(rec.total_amount,7360);
 // 1時間たたないうちは何もしない
 assert.equal(await runYahooAucpay(t.args),null);
 t.args.now=()=>NOW+AUCPAY_CHECK_MS;
 t.calls.length=0;await runYahooAucpay(t.args);
 assert.ok(t.calls.some(([n])=>n==='yahoo_aucpay_known'));
});
test('ページは最後まで見る（読み残しに届く）。月初は先月も読む',async()=>{
 const t=setup({pages:{'202612:1':list([row('26123000000001','w1257550264','7,360')],2),'202612:2':list([row('26120100000001','a1250000001','1,000')])},
  details:{'26123000000001':detail({sid:'26123000000001'}),'26120100000001':detail({sid:'26120100000001',id:'a1250000001'})}});
 await runYahooAucpay(t.args);
 assert.equal(t.fetched.filter(u=>u.includes('PaymentDetailList')).length,2);
 const k=setup({pages:{'202612:1':list([row('26123000000001','w1257550264','7,360')],2),'202612:2':list([row('26120100000001','a1250000001','1,000')])},
  details:{'26120100000001':detail({sid:'26120100000001',id:'a1250000001'})},known:['26123000000001']});
 const ks=await runYahooAucpay(k.args);
 assert.equal(ks.recorded,1); // 1ページ目が全部読み済みでも、2ページ目の読み残しを読む
 const jan=setup({pages:{'202701:1':list([]),'202612:1':list([])},details:{}});jan.args.now=()=>Date.parse('2027-01-02T10:00:00+09:00');
 await runYahooAucpay(jan.args);
 assert.deepEqual(jan.fetched.map(u=>new URL(u).searchParams.get('_indication')),['202701','202612']);
});
test('ログインが切れていても止まらず、次の明細へ進む。通知は1回だけ',async()=>{
 const t=setup({pages:{'202612:1':list([row('26123000000001','w1257550264','7,360'),row('26123000000002','x1257613165','4,000')])},
  details:{'26123000000002':detail({sid:'26123000000002',id:'x1257613165'})},redirect:'_settle_id=26123000000001'});
 const logs=[];t.args.log=async(kind,text,extra)=>logs.push([kind,text,extra]);
 const status=await runYahooAucpay(t.args);
 assert.match(status.error,/ログイン切れ/);assert.equal(status.recorded,1);
 assert.deepEqual(logs.filter(([k])=>k==='warn').map(([k,,e])=>[k,e?.account]),[['warn','ヤフオク1']]);
 assert.equal(t.calls.find(([n])=>n==='yahoo_aucpay_record')[1].p.settle_id,'26123000000002');
});
test('一覧が読めない月は飛ばして次の月へ。断られた時（429）だけ休む',async()=>{
 const jan=setup({pages:{'202612:1':list([row('26120100000001','a1250000001','1,000')])},details:{'26120100000001':detail({sid:'26120100000001',id:'a1250000001'})},redirect:'_indication=202701'});
 jan.args.now=()=>Date.parse('2027-01-02T10:00:00+09:00');
 const st=await runYahooAucpay(jan.args);assert.equal(st.recorded,1);
 const busy=setup({pages:{},details:{}});busy.args.fetchPage=async url=>({ok:false,status:429,url,headers:{get:()=>''}});
 const bs=await runYahooAucpay(busy.args);assert.ok(bs.pausedUntil>NOW);assert.equal(busy.args.storage.data.yahooAucpay.pausedUntil,bs.pausedUntil);
});
test('1件の記録に失敗しても次の明細へ進む',async()=>{
 const t=setup({pages:{'202612:1':list([row('26123000000001','w1257550264','7,360'),row('26123000000002','x1257613165','4,000')])},
  details:{'26123000000001':detail({sid:'26123000000001'}),'26123000000002':detail({sid:'26123000000002',id:'x1257613165'})}});
 const rpc=t.args.rpc;let n=0;t.args.rpc=async(name,args)=>{if(name==='yahoo_aucpay_record'&&n++===0)throw new Error('constraint');return rpc(name,args);};
 const st=await runYahooAucpay(t.args);assert.equal(st.recorded,1);assert.match(st.error,/控えに送れない/);
});
test('ショッピングの明細は次から読まない。ヤフオクのアカウントが無いプロファイルは何もしない',async()=>{
 const t=setup({pages:{'202612:1':list([row('26123000000009','w1257550269','500')])},details:{'26123000000009':detail({sid:'26123000000009',site:'購入：',siteName:'Yahoo!ショッピング'})}});
 await runYahooAucpay(t.args);
 assert.deepEqual(t.args.storage.data.yahooAucpay.skipped,['26123000000009']);
 t.args.now=()=>NOW+AUCPAY_CHECK_MS;t.fetched.length=0;await runYahooAucpay(t.args);
 assert.ok(!t.fetched.some(u=>u.includes('PaymentDetailItem')));
 const none=setup({pages:{},details:{},accounts:[{enabled:true,site:'mercari',label:'メルカリ2'}]});
 assert.equal(await runYahooAucpay(none.args),null);assert.equal(none.fetched.length,0);
});
test('一覧と明細の商品が違えば使わない。3回読めなければ次から飛ばす',async()=>{
 const t=setup({pages:{'202612:1':list([row('26123000000001','w1257550264','7,360')])},details:{'26123000000001':detail({sid:'26123000000001',id:'x9999999999'})}});
 for(let i=0;i<3;i++){t.args.now=()=>NOW+i*AUCPAY_CHECK_MS;const st=await runYahooAucpay(t.args);assert.equal(st.recorded,0);assert.equal(st.unreadable,1);}
 assert.ok(!t.calls.some(([n])=>n==='yahoo_aucpay_record'));
 assert.deepEqual(t.args.storage.data.yahooAucpay.skipped,['26123000000001']);
});
test('通信の失敗はログイン切れの通知にしない',async()=>{
 const t=setup({pages:{},details:{}});t.args.fetchPage=async()=>{throw new Error('network');};
 const logs=[];t.args.log=async(kind,text)=>logs.push(kind);
 const st=await runYahooAucpay(t.args);assert.match(st.error,/通信/);assert.ok(!logs.includes('warn'));
});
test('通信の失敗が3回続いたら、その回は打ち切る。記録の失敗も3回で飛ばす',async()=>{
 const rows=[1,2,3,4,5].map(i=>row('2612300000000'+i,'w125755026'+i,'1,000'));
 const t=setup({pages:{'202612:1':list(rows)},details:{}});const f=t.args.fetchPage;let n=0;
 t.args.fetchPage=async(u,o)=>u.includes('PaymentDetailItem')?(n++,{ok:false,status:500,url:u,headers:{get:()=>''}}):f(u,o);
 await runYahooAucpay(t.args);assert.equal(n,3);
 const r=setup({pages:{'202612:1':list([row('26123000000001','w1257550264','7,360')])},details:{'26123000000001':detail({sid:'26123000000001'})}});
 r.args.rpc=async name=>{if(name==='yahoo_aucpay_record')throw new Error('constraint');return [];};
 for(let i=0;i<3;i++){r.args.now=()=>NOW+i*AUCPAY_CHECK_MS;await runYahooAucpay(r.args);}
 assert.deepEqual(r.args.storage.data.yahooAucpay.skipped,['26123000000001']);
});
test('ボタンを押す・書き込む読み方はしない（GETだけ）',async()=>{
 const t=setup({pages:{'202612:1':list([row('26123000000001','w1257550264','7,360')])},details:{'26123000000001':detail({sid:'26123000000001'})}});
 const opts=[];const f=t.args.fetchPage;t.args.fetchPage=async(u,o)=>{opts.push(o);return f(u,o);};
 await runYahooAucpay(t.args);
 assert.ok(opts.every(o=>!o.method&&!o.body));
});
