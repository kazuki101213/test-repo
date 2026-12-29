const fs=require('node:fs'), vm=require('node:vm'), ts=require('typescript'), assert=require('node:assert/strict');
const compile=file=>ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const names={exports:{}};vm.runInNewContext(compile('packages/shared/src/staffNames.ts'),names);
const skus={exports:{}};vm.runInNewContext(compile('packages/shared/src/sku.ts'),skus);
const codes=['AA','DD','EE','HH','II','KK','LL','MM'];
const staff=[...codes,'FF','GG','JJ','NN'].reverse().map(code=>({id:code,code,name:code==='AA'?'長部一輝':code,role:code==='AA'?'admin':'deliverer',is_active:code!=='NN'}));
staff.push({id:'OO',code:'OO',name:'石嶋俊紀',role:'admin',is_active:true});
const assigneeCodes=['AA','DD','HH','II','LL','MM'];
assert.deepEqual(Array.from(names.exports.deliveryStaffOptions(staff),s=>s.code),[...codes.filter(code=>code!=='EE'),'OO'],'辞めた石川（EE）は選択肢に出さない');
assert.deepEqual(Array.from(names.exports.inventoryPurchaserOptions(staff),s=>s.id),['AA','OO'],'仕入担当者の絞り込みにも出さない');
{const buyers=[{id:'AA',code:'AA',role:'admin'},{id:'EE',code:'EE',role:'purchaser'},{id:'DD',code:'DD',role:'deliverer'}];
 assert.deepEqual(Array.from(names.exports.purchaserChoices(buyers),s=>s.id),['AA']);
 assert.deepEqual(Array.from(names.exports.purchaserChoices(buyers,'EE'),s=>s.id),['AA','EE'],'石川の記録を開いたときは今の担当者を残す');}
assert.deepEqual(Array.from(names.exports.deliveryStaffOptions(staff,'assignee'),s=>s.code),assigneeCodes);
assert.equal(names.exports.staffDisplayName({name:'old',code:'AA',display_name:'old'}),'AA 長部 一輝');
assert.equal(names.exports.staffDisplayName({name:'石川秀樹',code:'EE',display_name:'EE 石川 秀櫢'}),'EE 石川 秀樹');
assert.equal(names.exports.staffDisplayName('石川 秀櫢'),'EE 石川 秀樹');
const spare={id:'spare',title:'リモコン',cost_amount:1230,purchased_at:'2026-09-01',marketplace:'ヤフオク',marketplace_item_id:'spare-id',tracking_no:'spare-track',owner_staff_id:'AA'};
let cursor=0, dirty=true, tree, pending=[], saved, selectedDraft;const hooks=[];
const react={
 useState(initial){const i=cursor++;if(!hooks[i])hooks[i]={value:typeof initial==='function'?initial():initial};return[hooks[i].value,value=>{hooks[i].value=typeof value==='function'?value(hooks[i].value):value;dirty=true;}];},
 useLayoutEffect(){},
 useRef(value){const i=cursor++;return(hooks[i]??={current:value});},
 useEffect(fn,deps){const i=cursor++,old=hooks[i];if(!old||deps.some((v,j)=>v!==old.deps[j])){old?.cleanup?.();const h=hooks[i]={deps};pending.push(()=>{h.cleanup=fn();});}},
};
const jsx=(type,props)=>({type,props});
const shared={...require('./marketplace-account-modules.cjs'),...names.exports,...skus.exports,CONDITIONS:['非常に良い'],MARKETPLACES:['メルカリ','ヤフオク','その他','Amazon返品','動作品Amazon返品'],SALES_CHANNELS:['FBA'],WORK_STREAMS:['ブルーレイ','付属品'],WORK_STREAM_LABELS:{'テレビ':'モニター・テレビ','ブルーレイ':'ブルーレイレコーダー','付属品':'付属品','その他':'その他（旧）','小型':'小型','標準':'標準','大型':'大型','特大型':'特大型'},yen:v=>String(v),fetchSpareAccessories:async()=>currentSpares};
const channels={exports:{}};vm.runInNewContext(compile('packages/shared/src/salesChannels.ts'),channels);Object.assign(shared,channels.exports);
const purchaseKind={exports:{}};vm.runInNewContext(compile('packages/shared/src/purchaseKind.ts'),purchaseKind);Object.assign(shared,purchaseKind.exports);
let currentSpares=[spare];
const focusHandlers=new Set();
const api={fetchPurchasePaymentHint:async()=>null,fetchPurchaseDraftDate:async()=>null,fetchPurchaseDraftCod:async()=>null,learnPaymentCardNumber:async()=>{},fetchStaff:async()=>staff,fetchCards:async()=>[{id:'amex',name:'アメックスカード'}],nextLotSeq:async()=>5000,fetchProductCandidates:async()=>[],createItem:async(payload,id)=>{saved={payload,id};return{id:'created',sku:'body-sku',accessory_sku:'accessory-sku'};}};
const context={exports:{},require:id=>id==='../components/entryWidth'?require('./entry-width-module.cjs'):id==='react'?react:id==='react/jsx-runtime'?{jsx,jsxs:jsx}:id==='@bussan/shared'?{...shared,...require('./poll-while-in-use-module.cjs')(()=>context.window)}:id==='../api'?api:id==='../purchaseUrl'?{buildPurchaseUrl:()=>null,parsePurchaseUrl:()=>null}:{default:'select'},setTimeout:fn=>{fn();return 1;},clearTimeout(){},Date,URL,window:{setInterval(){},clearInterval(){},addEventListener(name,fn){if(name==='focus')focusHandlers.add(fn);},removeEventListener(name,fn){focusHandlers.delete(fn);}},document:{visibilityState:'visible',addEventListener(){},removeEventListener(){}}};
vm.runInNewContext(compile('apps/admin/src/pages/NewPurchase.tsx'),context);
function render(){cursor=0;dirty=false;tree=context.exports.default({me:staff.find(s=>s.code==='AA'),draft:selectedDraft});for(const fn of pending.splice(0))fn();}
async function settle(){for(let i=0;i<12;i++){if(dirty)render();await Promise.resolve();}}
function all(node,output=[]){if(!node||typeof node!=='object')return output;if(Array.isArray(node)){node.forEach(n=>all(n,output));return output;}output.push(node);all(node.props?.children,output);return output;}
function field(label){const node=all(tree).find(n=>n.type==='label'&&all(n.props.children).some(c=>c.type==='span'&&c.props.children===label));assert(node,label);return all(node.props.children).find(n=>(n.type==='input'||(n.props&&'value' in n.props&&!['select','textarea','option','label','span'].includes(n.type)))||n.type==='select'||n.type==='textarea'||n.type==='default');}
(async()=>{
 await settle();
 assert.equal(field('支払い方法').props.value,'amex');assert.equal(field('作業ライン').props.value,'ブルーレイ');
 for(const [label,value] of [['納品担当者','DD'],['型番','本体型番'],['ASIN','B000000001'],['仕入金額（円）','43210'],['商品ID','body-id'],['追跡番号','body-track'],['作業ライン','ブルーレイ']]){field(label).props.onChange({target:{value}});await settle();}
 all(tree).find(n=>n.type==='input'&&n.props.name==='purchase-spare'&&n.props.value==='spare').props.onChange();await settle();
 for(const [label,value] of [['納品担当者','DD'],['型番','本体型番'],['ASIN','B000000001'],['仕入金額（円）',43210],['商品ID','body-id'],['追跡番号','body-track']])assert.equal(field(label).props.value,value,label+' must stay unchanged');
 assert.deepEqual(all(field('納品担当者')).filter(n=>n.type==='option'&&n.props.value).map(n=>n.props.value),assigneeCodes);
 // 2026-12-22：販売想定価格を手で変えたら、振込想定金額がAmazonの手数料APIの値に変わり、その値で登録される。
 const payoutCalls=[];api.amazonPayoutFor=async(asin,price)=>{payoutCalls.push([asin,price]);return price-3000;};
 field('販売想定価格').props.onChange({target:{value:'20000'}});await settle();
 assert.deepEqual(payoutCalls,[['B000000001',20000]]);assert.equal(field('振込想定金額').props.value,17000);
 await all(tree).find(n=>n.type==='form').props.onSubmit({preventDefault(){}});await settle();
 assert(saved);assert.equal(saved.id,'spare');assert.equal(saved.payload.title,'本体型番');assert.equal(saved.payload.cost_amount,43210);assert.equal(saved.payload.is_accessory,false);
 assert.equal(saved.payload.planned_price,20000);assert.equal(saved.payload.planned_payout,17000);assert.equal(payoutCalls.length,1,'計算済みなら登録時にもう一度呼ばない');
 // A reserve allocated in another screen is rejected before registration, without clearing body inputs.
 hooks.splice(0);cursor=0;pending=[];saved=undefined;dirty=true;await settle();
 for(const [label,value] of [['納品担当者','DD'],['型番','維持する本体'],['ASIN','B000000002'],['仕入金額（円）','24409'],['商品ID','c1243675380'],['追跡番号','body-track']]){field(label).props.onChange({target:{value}});await settle();}
 all(tree).find(n=>n.type==='input'&&n.props.name==='purchase-spare'&&n.props.value==='spare').props.onChange();await settle();
 currentSpares=[{...spare,used_for_item_id:'other-item'}];
 await all(tree).find(n=>n.type==='form').props.onSubmit({preventDefault(){}});await settle();
 assert.equal(saved,undefined);assert(JSON.stringify(tree).includes('すでに別の商品に使用'));assert.equal(field('型番').props.value,'維持する本体');assert.equal(field('仕入金額（円）').props.value,24409);assert.equal(field('商品ID').props.value,'c1243675380');
 api.createItem=async()=>{throw{message:'登録できません',details:'具体的な原因',hint:'再度確認してください'};};
 await all(tree).find(n=>n.type==='form').props.onSubmit({preventDefault(){}});await settle();
 assert(JSON.stringify(tree).includes('登録できません 具体的な原因 再度確認してください'));assert(!JSON.stringify(tree).includes('[object Object]'));assert.equal(field('型番').props.value,'維持する本体');
 // A selected import product fetches exactly its ID, never the whole product catalog.
 hooks.splice(0);cursor=0;pending=[];dirty=true;let lookups=[];
 api.fetchProduct=async id=>{lookups.push(id);return{id,asin:'B000000003',model_no:'SELECTED',maker:'SONY'};};
 api.fetchProductCandidates=async()=>{throw Error('Full catalog must not be read for a selected product');};
 selectedDraft={id:'draft',product_id:'selected-product',asin:'B000000003',model_no:'SELECTED',title:'SELECTED',marketplace:'ヤフオク',marketplace_item_id:'sample',purchased_at:'2026-10-01',cost_amount:1230};
 await settle();assert.deepEqual(lookups,['selected-product']);assert.equal(field('ASIN').props.value,'B000000003');
 console.log('Stale reserve prevented before save, input preservation and plain database error display passed');
 // The exact multi-letter serial must reach the atomic reserve registration.
 hooks.splice(0);cursor=0;pending=[];selectedDraft=null;dirty=true;currentSpares=[spare];saved=undefined;
 api.createItem=async(payload,id)=>{saved={payload,id};return{id:'created',sku:payload.sku};};
 await settle();
 all(tree).find(n=>n.type==='input'&&n.props.name==='purchase-spare'&&n.props.value==='spare').props.onChange();await settle();
 field('作業ライン').props.onChange({target:{value:'付属品'}});await settle();
 assert.equal(field('仕入先').props.value,'ヤフオク');assert.equal(field('商品ID').props.value,'spare-id');
 assert.equal(field('追跡番号').props.value,'spare-track');assert.equal(field('仕入金額（円）').props.value,1230);
 assert.equal(field('通番号').props.type,'text');assert.equal(field('通番号').props.inputMode,'text');
 field('通番号').props.onChange({target:{value:'1894AA'}});await settle();
 await all(tree).find(n=>n.type==='form').props.onSubmit({preventDefault(){}});await settle();
 assert(saved);assert.equal(saved.id,'spare');assert.equal(saved.payload.lot_seq,1894);assert.match(saved.payload.sku,/^1894aa-/);assert.equal(saved.payload.is_accessory,true);
 const inventory={exports:{}};vm.runInNewContext(compile('apps/admin/src/inventory.ts'),inventory);
 let parents=[{id:'root',lot_seq:1894,sku:'1894-AADD-20261001-100'},{id:'returned',lot_seq:1894,sku:'1894aa-AAII-20261002-0'}],requests=[];
 const db={from(){return{select(){return this},eq(){return this},then(resolve){return Promise.resolve({data:parents,error:null}).then(resolve)}}},rpc:async(name,args)=>{requests.push(args);return{data:{id:'registered',sku:args.p_item.sku},error:null}}};
 const realApi={exports:{},require:id=>id==='@bussan/shared'?{getSupabase:()=>db}:id==='./inventory'?inventory.exports:{}};vm.runInNewContext(compile('apps/admin/src/api.ts'),realApi);
 await realApi.exports.createItem(saved.payload,'spare');assert.match(requests[0].p_item.sku,/^1894aa-/);
 parents=[parents[0]];await assert.rejects(()=>realApi.exports.createItem(saved.payload,'spare'),/一意/);assert.equal(requests.length,1,'Never attach 1894aa to the only available 1894 body');
 // User's failing combination: an Amazon-return reserve is attached to 1894aa.
 for(const marketplace of ['Amazon返品','動作品Amazon返品']){
  hooks.splice(0);cursor=0;pending=[];selectedDraft=null;dirty=true;saved=undefined;currentSpares=[{...spare,marketplace}];let returnLookups=0;
  api.findInventoryForAmazonReturn=async()=>{returnLookups++;throw Error('Accessory registration must not allocate a new return suffix');};
  await settle();field('作業ライン').props.onChange({target:{value:'付属品'}});await settle();
  field('通番号').props.onChange({target:{value:'1894aa'}});await settle();
  all(tree).find(n=>n.type==='input'&&n.props.name==='purchase-spare'&&n.props.value==='spare').props.onChange();await settle();
  assert.equal(field('仕入先').props.value,marketplace);assert.equal(field('作業ライン').props.value,'付属品');assert.equal(field('通番号').props.value,'1894aa');
  await all(tree).find(n=>n.type==='form').props.onSubmit({preventDefault(){}});await settle();
  assert.equal(returnLookups,0);assert(saved);assert.equal(saved.payload.is_accessory,true);assert.equal(saved.payload.marketplace,marketplace);assert.equal(saved.payload.title,'リモコン');assert.match(saved.payload.sku,/^1894aa-/);
  parents=[{id:'original',lot_seq:1894,sku:'1894-EEKK-20260701-1540'},{id:'return-a',lot_seq:1894,sku:'1894a-AAEE-20260927-0'},{id:'return-aa',lot_seq:1894,sku:'1894aa-AAII-20260921-0'}];
  await realApi.exports.createItem(saved.payload,'spare');assert.match(requests.at(-1).p_item.sku,/^1894aa-/);
 }
 console.log('Main form preserved; atomic spare save retains 1894aa; six eligible delivery assignees passed');
 // A purchase-list accessory keeps its own purchase when a reserve is also chosen (2557: AC adapter + remote).
 hooks.splice(0);cursor=0;pending=[];dirty=true;currentSpares=[spare];saved=undefined;
 api.createItem=async(payload,id)=>{saved={payload,id};return{id:'adapter',sku:'2557-AAMM-20261129-77',accessory_sku:'2557-AAMM-20261129-117'};};
 selectedDraft={id:'draft-adapter',title:'SONY ACアダプター AC-NB12A',marketplace:'メルカリ',marketplace_item_id:'m-adapter',purchased_at:'2026-11-29',cost_amount:777};
 await settle();field('作業ライン').props.onChange({target:{value:'付属品'}});await settle();
 field('通番号').props.onChange({target:{value:'2557'}});await settle();
 all(tree).find(n=>n.type==='input'&&n.props.name==='purchase-spare'&&n.props.value==='spare').props.onChange();await settle();
 assert.equal(field('仕入金額（円）').props.value,777,'Purchase-list cost must stay');assert.equal(field('商品ID').props.value,'m-adapter','Purchase-list item must stay');
 assert(JSON.stringify(tree).includes('2つを同じ通番号に登録します'),'Both accessories must be announced');
 await all(tree).find(n=>n.type==='form').props.onSubmit({preventDefault(){}});await settle();
 assert(saved);assert.equal(saved.id,'spare');assert.equal(saved.payload.is_accessory,true);assert.equal(saved.payload.cost_amount,777);
 assert.equal(saved.payload.source_purchase_draft_id,'draft-adapter');assert.equal(saved.payload.marketplace_item_id,'m-adapter');
 selectedDraft=null;
 console.log('Purchase-list accessory and reserve are registered together without overwriting the purchase');
 // The requested location is the inventory registration form footer.
 for(const imported of [false,true]){
  hooks.splice(0);cursor=0;pending=[];dirty=true;currentSpares=[];saved=undefined;
  selectedDraft=imported?{id:'draft-spare',title:'TOSHIBA リモコン',marketplace:'メルカリ',marketplace_item_id:'m-draft',purchased_at:'2026-10-25',cost_amount:1800,asin:'B000000004',model_no:'SE-R0435'}:null;
  let spareWrite,inventoryWrites=0;
  api.createItem=async()=>{inventoryWrites++;throw Error('Spare registration must not create inventory');};
  api.registerPurchaseDraftSpare=async(id,input)=>{spareWrite={id,input};return'spare';};
  api.createSpareAccessory=async input=>{spareWrite={input};};
  await settle();
  if(!imported){for(const [label,value] of [['型番','SE-R0435'],['仕入金額（円）','1800'],['商品ID','m-manual'],['ASIN','B000000004']]){field(label).props.onChange({target:{value}});await settle();}}
  field('追跡番号').props.onChange({target:{value:'tracking-fixture'}});await settle();
  const actions=all(tree).find(n=>n.props?.className==='toolbar registration-actions');
  assert.equal(actions.props.children[0].props.children,'予備登録');assert.equal(actions.props.children[0].props.type,'button');assert.equal(actions.props.children[1].props.children,'在庫登録');
  actions.props.children[0].props.onClick();await settle();
  const modal=all(tree).find(n=>typeof n.props?.save==='function');assert(modal,'Form footer must open spare registration');
  assert.equal(modal.props.draft.cost_amount,1800);assert.equal(modal.props.draft.marketplace_item_id,imported?'m-draft':'m-manual');
  await modal.props.save({owner_staff_id:'II',title:'リモコン',manufacturer:'TOSHIBA',purchased_at:'2026-10-25',cost_amount:1800});
  assert.equal(inventoryWrites,0);assert.equal(spareWrite.input.tracking_no,'tracking-fixture');assert.equal(spareWrite.input.model_no,'SE-R0435');assert.equal(spareWrite.input.asin,'B000000004');
  if(imported){assert.equal(spareWrite.id,'draft-spare');}else{assert.equal(spareWrite.input.usage_note,null);assert.equal(spareWrite.input.source_sku,null);assert.equal(spareWrite.input.owner_name,'II');}
  modal.props.onRegistered();await settle();assert(!all(tree).some(n=>typeof n.props?.save==='function'));assert.equal(field('商品ID').props.value,'');
 }
 console.log('Inventory form: spare button directly left of stock button; imported and manual purchases preserve metadata without creating inventory');

 // 2026-12-27：同じASINが2人の商品リストにあるとき、候補は選んだ仕入担当者の分だけ。その人のリストに無い商品は、もう1人の分を出す。
 {
  hooks.splice(0);cursor=0;pending=[];selectedDraft=null;dirty=true;currentSpares=[];saved=undefined;
  const row=(id,owner,asin,price,target)=>({id,owner_staff_id:owner,asin,model_no:'DMR-BRW550',list_price:price,payout_estimate:price-2600,target_cost:target,is_active:true});
  const catalog=[row('aa-1','AA','B0PAIR0001',16980,10983),row('oo-1','OO','B0PAIR0001',16850,10890),row('oo-2','OO','B0OOONLY01',9000,5000),row('aa-3','AA','B0AAONLY01',8000,4000)];
  const asked=[];api.fetchProductCandidates=async(term,owner)=>{asked.push([term,owner]);return catalog.filter(r=>r.asin===term||r.model_no.includes(term));};
  api.createItem=async payload=>{saved={payload};return{id:'created',sku:'pair-sku'};};
  const options=()=>all(tree).filter(n=>n.type==='button'&&n.props.role==='option');
  const labels=()=>options().map(n=>[].concat(n.props.children).join(''));
  await settle();
  field('商品リスト検索').props.onChange({target:{value:'BRW550'}});await settle();
  assert.deepEqual(asked.at(-1),['BRW550','AA']);
  assert.deepEqual(options().map(n=>n.key??n.props.key).length,3);
  assert.equal(labels().filter(t=>t.includes('B0PAIR0001')).length,1,'同じ商品を2件出さない');
  assert(labels().some(t=>t.includes('B0PAIR0001')&&t.includes('10983')),'長部を選んでいるときは長部の分');
  assert(labels().some(t=>t.includes('B0OOONLY01')),'長部のリストに無い商品は石嶋の分を出す');
  // 仕入担当者を石嶋に変えると、候補も石嶋の分になる
  field('仕入担当者').props.onChange({target:{value:'OO'}});await settle();
  assert.deepEqual(asked.at(-1),['BRW550','OO']);
  assert.equal(labels().filter(t=>t.includes('B0PAIR0001')).length,1);assert(labels().some(t=>t.includes('B0PAIR0001')&&t.includes('10890')));
  assert(labels().some(t=>t.includes('B0AAONLY01')),'石嶋のリストに無い商品は長部の分を出す');
  options()[labels().findIndex(t=>t.includes('B0PAIR0001'))].props.onClick();await settle();
  assert.equal(field('販売想定価格').props.value,16850);
  // 選んだ後に仕入担当者を変えたら、その人の商品に付け替わり、価格もその人の分になる
  field('仕入担当者').props.onChange({target:{value:'AA'}});await settle();
  assert.equal(field('販売想定価格').props.value,16980);assert.equal(field('ASIN').props.value,'B0PAIR0001');
  // 価格を手で直した後なら、付け替えても手で入れた価格は残す
  api.amazonPayoutFor=async(asin,price)=>price-3000;
  field('販売想定価格').props.onChange({target:{value:'17500'}});await settle();
  field('仕入担当者').props.onChange({target:{value:'OO'}});await settle();
  assert.equal(field('販売想定価格').props.value,17500);assert.equal(field('振込想定金額').props.value,14500);
  for(const [label,value] of [['納品担当者','DD'],['仕入金額（円）','5000']]){field(label).props.onChange({target:{value}});await settle();}
  await all(tree).find(n=>n.type==='form').props.onSubmit({preventDefault(){}});await settle();
  assert(saved);assert.equal(saved.payload.product_id,'oo-1');assert.equal(saved.payload.purchaser_id,'OO');assert.equal(saved.payload.planned_price,17500);
  // 仕入れリストから開いた商品も、開いたまま仕入担当者を選び直すと、その人の商品・価格に切り替わる
  hooks.splice(0);cursor=0;pending=[];dirty=true;api.fetchProduct=async id=>catalog.find(r=>r.id===id);
  selectedDraft={id:'draft-pair',product_id:'aa-1',asin:'B0PAIR0001',model_no:'DMR-BRW550',title:'DMR-BRW550',marketplace:'ヤフオク',marketplace_item_id:'pair',purchased_at:'2026-12-27',cost_amount:5000,purchaser_id:'AA',planned_price:16980,planned_payout:14380};
  await settle();assert.equal(field('販売想定価格').props.value,16980);
  selectedDraft={...selectedDraft,purchaser_id:'OO',product_id:'oo-1',planned_price:16850,planned_payout:14250};dirty=true;await settle();
  await settle();assert.equal(field('仕入担当者').props.value,'OO');assert.equal(field('販売想定価格').props.value,16850);
  selectedDraft=null;
  // 片方しか検索に当たらなかった商品は、選んだ人の分も読みにいく
  const queries=[];const productDb={from(table){const q={table,filters:[]};queries.push(q);const chain={then:(ok,ng)=>Promise.resolve({data:q.asins?catalog.filter(r=>r.owner_staff_id===q.owner&&q.asins.includes(r.asin)):[catalog[1],catalog[2]],error:null}).then(ok,ng)};
   for(const name of ['select','order','range','or'])chain[name]=()=>chain;chain.eq=(k,v)=>{if(k==='owner_staff_id')q.owner=v;return chain;};chain.in=(k,v)=>{q.asins=Array.from(v);return chain;};return chain;}};
  const candidateApi={exports:{},require:id=>id==='@bussan/shared'?{getSupabase:()=>productDb}:id==='./inventory'?inventory.exports:{}};vm.runInNewContext(compile('apps/admin/src/api.ts'),candidateApi);
  const found=await candidateApi.exports.fetchProductCandidates('550','AA');
  assert.deepEqual(Array.from(queries.at(-1).asins),['B0PAIR0001','B0OOONLY01']);assert.deepEqual(Array.from(found,r=>r.id),['oo-1','oo-2','aa-1']);
  const count=queries.length;await candidateApi.exports.fetchProductCandidates('550','OO');assert.equal(queries.length,count+1,'全部当たっていれば余分に読まない');
  console.log('Product candidates follow the selected purchaser without duplicate ASINs');
 }

 // 2026-12-27：仕入れリストからの登録は、控えで支払い方法が分かったときだけ入れる。分からなければ「—」（アメックスを入れない）。
 {
  api.fetchCards=async()=>[{id:'amex',name:'アメックスカード'},{id:'paypay',name:'PayPayカード'},{id:'saison',name:'セゾンカード'}];
  api.fetchProduct=async()=>null;
  const open=async(id,hint)=>{hooks.splice(0);cursor=0;pending=[];dirty=true;currentSpares=[];saved=undefined;api.fetchPurchasePaymentHint=hint;
   selectedDraft={id,title:'BDレコーダー',marketplace:'メルカリ',marketplace_item_id:id,purchased_at:'2026-12-27',cost_amount:5000,deliverer_id:'DD'};await settle();};
  const card=()=>field('支払い方法').props.value;
  const register=async()=>{await all(tree).find(n=>n.type==='form').props.onSubmit({preventDefault(){}});await settle();};
  await open('none',async()=>null);assert.equal(card(),'','控えが無ければ「—」');
  await register();assert(saved,'「—」のまま登録できる');assert.equal(saved.payload.card_id,null,'「—」のまま登録したら支払い方法は空');
  await open('failed',async()=>{throw Error('offline');});assert.equal(card(),'','控えを読めなければ「—」');
  let answer;await open('waiting',()=>new Promise(ok=>{answer=ok;}));assert.equal(card(),'','読み込み中も「—」');
  answer({method:'other',card_id:'paypay',card_last4:null,label:'PayPayクレジット'});await settle();assert.equal(card(),'paypay','控えが届いたらその支払い方法');
  await open('unknown-label',async()=>({method:'other',card_id:null,card_last4:null,label:'【PayPay決済限定】ゴールドクーポン'}));assert.equal(card(),'','対応の分からない支払いは「—」');
  await open('known',async()=>({method:'card',card_id:'saison',card_last4:'8109',label:'クレジットカード 下4桁8109'}));assert.equal(card(),'saison');
  await register();assert.equal(saved.payload.card_id,'saison');
  await open('unknown-card',async()=>({method:'card',card_id:null,card_last4:'9999',label:'クレジットカード 下4桁9999'}));assert.equal(card(),'');
  await register();assert.equal(saved,undefined,'下4桁だけ分かるカードは、選ぶまで登録しない');assert(JSON.stringify(tree).includes('下4桁9999'));
  // 控えが届く前に人が選んだものは、あとから届いた控えで変えない
  await open('chosen',()=>new Promise(ok=>{answer=ok;}));field('支払い方法').props.onChange({target:{value:'saison'}});await settle();
  answer({method:'other',card_id:'paypay',card_last4:null,label:'PayPayクレジット'});await settle();assert.equal(card(),'saison');
  // 仕入れリスト以外（手入力）の登録は今までどおりアメックス
  hooks.splice(0);cursor=0;pending=[];dirty=true;selectedDraft=null;await settle();assert.equal(card(),'amex');
  console.log('Purchase-list payment stays blank unless the recorded payment identifies it');
 }
 // 2026-12-29 ヤフオクの購入日は支払い日。分からなければ空のまま登録を止め、画面を開いたあとの支払いも反映し、手で入れた日付は変えない。
 {
  const paid='2026-12-29',open=async draft=>{focusHandlers.clear();for(const h of hooks)h?.cleanup?.();hooks.splice(0);cursor=0;pending=[];dirty=true;currentSpares=[];saved=undefined;selectedDraft={id:'draft-paid',title:'BD',marketplace:'ヤフオク',marketplace_item_id:'t1',purchased_at:null,cost_amount:5000,...draft};await settle();await settle();};
  const date=()=>field('購入日').props.value,note=()=>JSON.stringify(tree).includes('支払い日がまだ分かりません');
  const focus=async()=>{for(const fn of [...focusHandlers])fn();await settle();await settle();};
  let reads=0,stored=null;api.fetchPurchaseDraftDate=async()=>{reads++;return stored;};
  api.createItem=async(payload,id)=>{saved={payload,id};return{id:'created',sku:'sku'};};
  await open({});assert.equal(date(),'','支払い日が分からなければ空');assert(note());
  await all(tree).find(n=>n.type==='form').props.onSubmit({preventDefault(){}});await settle();
  assert.equal(saved,undefined,'空のままでは登録しない');assert(JSON.stringify(tree).includes('購入日（支払った日）を入力してください'));
  stored=paid;await focus();assert.equal(date(),paid,'開いたあとの支払いを反映');assert(!note());
  await open({});assert.equal(date(),paid,'一覧が古くても支払い日');
  stored=null;await open({});field('購入日').props.onChange({target:{value:'2026-12-27'}});await settle();assert(!note());
  stored=paid;await focus();assert.equal(date(),'2026-12-27','手で入れた日付は変えない');
  api.fetchPurchaseDraftDate=async()=>{throw new Error('offline');};await open({purchased_at:paid});assert.equal(date(),paid);
  reads=0;api.fetchPurchaseDraftDate=async()=>{reads++;return stored;};await open({marketplace:'ヤフフリ',purchased_at:'2026-12-25'});assert.equal(date(),'2026-12-25');assert.equal(reads,0,'ほかの仕入先は今までどおり');
  selectedDraft=null;
  console.log('Yahoo auction purchase date is the payment date, or stays blank and blocks registration');
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
