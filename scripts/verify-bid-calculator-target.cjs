// 入札計算ツール：上限額が商品リストの仕入れ目標金額と同じ計算になっていること（2026-12-29 ユーザー指示）。
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const html=fs.readFileSync('apps/delivery/src/bid-calculator/calculator.html','utf8');
const script=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match=>match[1]).find(text=>text.includes('function calculate_m()'));
const nodes=new Map(),checked={};
const node=id=>{if(!nodes.has(id))nodes.set(id,{id,value:'',checked:false,style:{},innerHTML:'',textContent:'',scrollIntoView(){},setAttribute(){},replaceChildren(){},appendChild(){},closest(){return {style:{},classList:{add(){},remove(){}}};}});return nodes.get(id);};
const document={getElementById:node,createElement:()=>({}),addEventListener(){},querySelectorAll:()=>[],
 querySelector:selector=>{const name=selector.match(/^input\[name="(rate(?:_m)?)"\]:checked$/)?.[1];assert(name,'Unexpected selector '+selector);return checked[name]?{value:checked[name]}:null;}};
const alerts=[];
const context=vm.createContext({document,window:{},alert:text=>alerts.push(text),setTimeout,clearTimeout,AbortController,URLSearchParams,console});
vm.runInContext(script+'\n;globalThis.t={bidBase,withBidCosts,buildBussanCatalog,installCatalog,calculate,calculate_m,onModelSelect,onModelSelect_m,loadBussanData,setSession(s){bussanSession=s;}};',context);
const {t}=context,plain=value=>JSON.parse(JSON.stringify(value));
const amounts=id=>[...node(id).innerHTML.matchAll(/font-size:34px[^>]*>¥([\d,]+)</g)].map(match=>Number(match[1].replaceAll(',','')));

// 画面に出る選択肢は2つだけ。前の掛け率の文字が残っていない。
for(const name of ['rate','rate_m'])assert.deepEqual([...html.matchAll(new RegExp('name="'+name+'" value="([^"]+)"','g'))].map(match=>match[1]),['profit35','target']);
assert.doesNotMatch(html.replace(/\/\/[^\n]*/g,''),/×\s?0\.(55|65|70)|掛け率/);

const product=(over={})=>({id:'p1',product_no:'1',asin:'A1',model_no:'BD-1',maker:'SONY',list_price:50000,payout_estimate:44000,target_cost:34000,turnover:'中',...over});
const monitor=product({id:'m1',product_no:'2',asin:'A2',model_no:'MON-1',maker:'DELL',list_price:60001,payout_estimate:53000,target_cost:42800});
// 仕入れ目標は計算し直さずそのまま、利益35%は振込想定−販売想定×35%（四捨五入）。
assert.equal(t.bidBase({targetCost:34000,payoutEstimate:44000,amazonPrice:50000},'target').amount,34000);
assert.equal(t.bidBase({targetCost:34000,payoutEstimate:44000,amazonPrice:50000},'profit35').amount,26500);
assert.equal(t.bidBase({targetCost:42800,payoutEstimate:53000,amazonPrice:60001},'profit35').amount,53000-21000);
assert.throws(()=>t.bidBase({targetCost:1,payoutEstimate:1,amazonPrice:1},'0.55'));

// 実際の計算画面：送料・加算・税・端数処理は前のまま。
t.installCatalog(t.buildBussanCatalog([product(),monitor],[]));
const run=(suffix,model,kind,shipping,box)=>{node('modelNumber'+suffix).value=model;suffix?t.onModelSelect_m():t.onModelSelect();checked['rate'+suffix]=kind;node('shippingCost'+suffix).value=String(shipping);node('adj_box'+suffix).checked=!!box;suffix?t.calculate_m():t.calculate();return amounts('resultContent'+suffix);};
assert.deepEqual(run('','BD-1','target',1000),[33310,30310]);
assert.deepEqual(run('','BD-1','profit35',1000,true),[26310,24010]);
assert.deepEqual(run('_m','MON-1','target',2000),[41110,37410]);
assert.deepEqual(run('_m','MON-1','profit35',2000,true),[30810,28110]);
assert.match(node('resultContent').innerHTML,/振込想定金額 ¥44,000 − 販売想定金額 ¥50,000 × 35% = ¥26,500/);

// 金額が空の商品は計算せず、理由を画面に出す。0円の仕入れ目標は空とは別。
for(const [over,label] of [[{target_cost:null},'仕入れ目標金額未設定'],[{payout_estimate:null},'振込想定金額未設定']]){
 t.installCatalog(t.buildBussanCatalog([product(over)],[]));
 node('resultContent').innerHTML='';assert.deepEqual(run('','BD-1','target',0),[]);
 assert.match(node('priceInfoContent').innerHTML,new RegExp(label));assert.match(node('bussanIssues').textContent,new RegExp(label));
}
assert.deepEqual(plain(t.buildBussanCatalog([product({target_cost:0})],[]).bd[0].errors),[]);

// 公開の商品データを読む担当者：金額はログインした権限で読んだ商品から合わせる。
const row={id:'p1',selection:'BD-1',model:'BD-1',maker:'SONY',amazonPrice:50000,rotation:'中',stock:0,errors:[]};
const merge=products=>plain(t.withBidCosts({bd:[row],monitor:[],issues:[]},products));
assert.deepEqual([merge([product()]).bd[0].targetCost,merge([product()]).bd[0].payoutEstimate,merge([product()]).bd[0].errors.length],[34000,44000,0]);
assert.match(merge([]).bd[0].errors.join(),/仕入れ目標金額未設定.*振込想定金額未設定/);
assert.match(merge([product({list_price:51000})]).bd[0].errors.join(),/取得中に変わりました/);

(async()=>{
 const calls=[];
 context.fetch=async(url,options)=>{const path=String(url).replace(/^.*?(?=\/(?:rest|functions)\/)/,'');calls.push([path,options.headers.Authorization]);
  const body=path.startsWith('/rest/v1/profiles')?[{staff_id:'s'}]:path.startsWith('/rest/v1/staff')?[{role:'deliverer',is_active:true,can_use_bid_calculator:true}]
   :path.startsWith('/functions/')?{bd:[row],monitor:[],issues:[]}:path.includes('offset=0')?[product()]:[];
  return {ok:true,status:200,json:async()=>body};};
 t.setSession({token:'tok',userId:'u',expiresAt:Date.now()+60000});
 await t.loadBussanData();
 assert.deepEqual(run('','BD-1','target',1000),[33310,30310]);
 const costs=calls.filter(([path])=>path.startsWith('/rest/v1/products'));
 assert(costs.length>=1&&costs.every(([path,auth])=>auth==='Bearer tok'&&/target_cost/.test(path)&&/payout_estimate/.test(path)));
 // 公開データには仕入れ目標・振込想定の金額を載せない（8万円以上かどうかだけ）。
 const publicSource=fs.readFileSync('supabase/functions/public-bid-catalog/index.ts','utf8');
 const publicItem=publicSource.match(/const item = \{([\s\S]*?)\n      \};/)?.[1];assert(publicItem);
 assert.doesNotMatch(publicItem,/\btargetCost\b|target_cost|payout/);assert.doesNotMatch(publicSource,/payout/i);
 console.log('PASS: bid calculator uses the product-list target cost and the 35% profit base, keeps shipping/tax/rounding, and reads costs only with the signed-in session');
})().catch(error=>{console.error(error);process.exit(1);});
