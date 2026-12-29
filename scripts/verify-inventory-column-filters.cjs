const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),assert=require('node:assert/strict');
const compile=file=>ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const buyerNames={exports:{}};vm.runInNewContext(compile('packages/shared/src/staffNames.ts'),buyerNames);
const inventory={exports:{}};vm.runInNewContext(compile('apps/admin/src/inventory.ts'),inventory);
const notice={exports:{},URL};vm.runInNewContext(compile('packages/shared/src/noticeUrl.ts'),notice);
const shared={trackingDigits:()=>null,openTracking:async()=>{},...require('./marketplace-account-modules.cjs'),...notice.exports,HELD_STATUSES:['受取前','検品中','Amazon返送依頼','Amazon補填申請中','商品登録前','動作不良'],productModelText:i=>i.model_no||i.title||'未登録',staffDisplayName:s=>s||'',purchaserChoices:rows=>rows.filter(row=>row.role!=='deliverer'),deliveryStaffOptions:s=>s,inventoryPurchaserOptions:buyerNames.exports.inventoryPurchaserOptions,STATUSES:['受取前','販売済'],CONDITIONS:[],MARKETPLACES:['Amazon返品','動作品Amazon返品'],SALES_CHANNELS:['FBA','自己発送'],jpDate:s=>s||'—',yen:n=>String(n??'—')};
const stateConstants={exports:{}};vm.runInNewContext(compile('packages/shared/src/constants.ts'),stateConstants);const stateSearch={exports:require('./marketplace-account-modules.cjs')};Object.assign(shared,stateSearch.exports);const channels={exports:{}};vm.runInNewContext(compile('packages/shared/src/salesChannels.ts'),channels);Object.assign(shared,channels.exports);
const filters={exports:{},require:name=>name==='@bussan/shared'?shared:inventory.exports};vm.runInNewContext(compile('apps/admin/src/inventoryFilters.ts'),filters);
const search={exports:{},require:name=>name==='@bussan/shared'?shared:inventory.exports};vm.runInNewContext(compile('apps/admin/src/inventorySearch.ts'),search);
const row={id:'1',sku:'2204-AAII-20261007-100',lot_seq:2204,is_accessory:false,title:'body',marketplace_item_id:'u123',marketplace_url:'https://auctions.yahoo.co.jp/jp/auction/u123',model_no:'MODEL',purchaser_name:'AA',deliverer_name:'II',asin:'B000000001',cost_amount:1000,amazon_refund_amount:-1234,non_amazon_refund_amount:0,inventory_refund_amount:0,purchased_at:'2026-10-07',memo:'購入者コメント\n続き',latest_comment:'納品者コメント',status:'受取前',marketplace:'Amazon返品',sales_channel:'FBA',planned_price:2000,expected_profit:400,product_sold_price:null,product_profit:null};
const rows=[row,{...row,id:'2',sku:'2204c-AAII-20260901-123',is_accessory:true,title:'remote',cost_amount:1230,sold_price:200,payout_amount:150,product_sold_price:9999,product_payout_amount:8888},{...row,id:'3',sku:'2277b-AAII-20261007-100',lot_seq:2277,cost_amount:2000,amazon_refund_amount:0,purchased_at:null,memo:null}];
const f=(values=null,from='',to='')=>({values,from,to});const apply=filters.exports.filterInventoryColumns;
assert.equal(apply(rows,{amazon_refund:f(null,'-2000','-1')}).length,2);
assert.equal(apply(rows,{cost:f(null,'1000','1230'),registration:f(['本体'])}).length,1);
assert.equal(apply(rows,{serial:f(['2277b'])}).length,1);
assert.equal(apply(rows,{purchased_at:f(null,'2026-10-07','2026-10-07')}).length,2);
assert.equal(apply(rows,{purchased_at:f([''])}).length,1);
assert.equal(apply(rows,{status:f([])}).length,0);
assert.equal(apply(rows,{}),rows);
assert.equal(apply(Array.from({length:1001},(_,i)=>({...row,id:String(i),sku:`${i}-AAII-20261007-100`,lot_seq:i})),{serial:f(['1000'])}).length,1);
assert.equal(Object.keys(filters.exports.inventoryColumns).length,34);
assert.equal(shared.matchesInventoryFilters({...row,marketplace:'動作品Amazon返品'},{marketplace:['Amazon返品']}),false);
assert.equal(shared.matchesInventoryFilters({...row,marketplace:'Amazon返品',sales_channel:'FBA'},{marketplace:['Amazon返品'],sales_channel:['FBA'],status:['受取前']}),true);
assert.equal(shared.matchesInventoryFilters({...row,marketplace:'Amazon返品',sales_channel:'自己発送'},{marketplace:['Amazon返品'],sales_channel:['FBA']}),false);
const accessory=rows[1];
assert.equal(filters.exports.inventoryColumns.sold_price.value(accessory),200);
assert.equal(filters.exports.inventoryColumns.payout.value(accessory),150);
for(const value of [null,0]) {
 assert.equal(filters.exports.salePrice({...accessory,sold_price:value}),value);
 assert.equal(filters.exports.salePayout({...accessory,payout_amount:value}),value);
}
// 2026-12-24：販売価格・振込金額はその行の欄をそのまま出す（通番号グループの値に置き換えない）。
assert.equal(filters.exports.salePrice({...row,sold_price:1500,product_sold_price:9999}),1500);
assert.equal(filters.exports.salePayout({...row,payout_amount:1200,product_payout_amount:8888}),1200);
assert.equal(apply(rows,{sold_price:f(['200'])})[0].id,'2');
let cursor=0,dirty=true,pending=[],tree,lastRequest;const hooks=[];
const react={useState(v){const i=cursor++;if(!hooks[i])hooks[i]={value:typeof v==='function'?v():v};return[hooks[i].value,n=>{hooks[i].value=typeof n==='function'?n(hooks[i].value):n;dirty=true;}];},useRef(v){return hooks[cursor++]??={current:v};},useMemo(fn,deps){const i=cursor++,h=hooks[i];if(!h||deps.some((d,j)=>d!==h.deps[j]))hooks[i]={value:fn(),deps};return hooks[i].value;},useCallback(fn,deps){return this.useMemo(()=>fn,deps);},useEffect(fn,deps){const i=cursor++,h=hooks[i];if(!h||deps.some((d,j)=>d!==h.deps[j])){h?.cleanup?.();const next=hooks[i]={deps};pending.push(()=>{next.cleanup=fn();});}}};
// Hook methods are imported as standalone functions.
react.useCallback=(fn,deps)=>react.useMemo(()=>fn,deps);
react.useLayoutEffect=react.useLayoutEffect??react.useEffect;
const buyerRoster=[{id:'ishijima',code:'OO',name:'石嶋俊紀',display_name:'OO 石嶋 俊紀'},{id:'other',code:'II',name:'久保田真由'},{id:'ishikawa',code:'EE',name:'石川秀樹'},{id:'osabe',code:'AA',name:'長部一輝'}];
let initialRead=true, finishInitial;
const jsx=(type,props)=>type==='approved-overview'?overviewModule.exports.default(props):({type,props});const api={fetchItems:async (q,signal,progress)=>{lastRequest=q;if(initialRead){initialRead=false;progress?.({items:rows,count:2});return new Promise(resolve=>{finishInitial=()=>resolve({items:rows,count:2})});}return{items:rows,count:2};},fetchStaff:async()=>buyerRoster,fetchPurchaseDrafts:async()=>[],fetchPurchaseDraftFillStaff:async()=>[],updatePurchaseDraftDeliverer:async()=>{},updatePurchaseDraftPurchaser:async()=>{}};
const draftsModule={exports:{},require:()=>react,Date};vm.runInNewContext(compile('apps/admin/src/hooks/usePurchaseDrafts.ts'),draftsModule);
const presentation={exports:{}};vm.runInNewContext(compile('packages/shared/src/inventoryPresentation.ts'),presentation);Object.assign(shared,presentation.exports);
const overviewModule={exports:{},require:name=>name==='react/jsx-runtime'?{jsx,jsxs:jsx}:name==='@bussan/shared'?shared:name==='../inventoryFilters'?filters.exports:{default:'component'}};vm.runInNewContext(compile('apps/admin/src/components/InventoryOverview.tsx'),overviewModule);
const context={exports:{},require:name=>/(^|\/)useDraftPlace$/.test(name)?{useDraftPlace:()=>({capture:()=>null,hold(){}})}:/(^|\/)useSearchJump$/.test(name)?{useSearchJump:()=>({hits:[],index:-1,currentId:null,currentPosition:-1,settled:false,hitClass:()=>'',next(){},prev(){}}),SearchJumpNav:()=>null,findScrollBox:()=>null,appFit:()=>1}:name==='../components/InventoryOverview'?{default:'approved-overview'}:name==='../hooks/usePurchaseSync'?{usePurchaseSync:()=>({syncing:false,message:'',error:null,startSync:async()=>{}})}:name==='../hooks/usePurchaseDrafts'?draftsModule.exports:name==='../hooks/useInventoryPage'?{useInventoryPage:(_scope,_owner,q)=>{lastRequest=q;return {rows,total:2,loading:initialRead,more:false,error:null,offset:0,earlier:false,hits:null,refresh:async()=>{},loadMore:()=>{},loadEarlier:()=>{},jumpTo:()=>{}};}}:name==='react'?react:name==='react/jsx-runtime'?{jsx,jsxs:jsx}:name==='@bussan/shared'?shared:name==='../api'?api:name==='../inventory'?inventory.exports:name==='../inventoryFilters'?filters.exports:name==='../inventorySearch'?search.exports:{default:name.includes('InventoryStateFilter')?'state-filter':name.includes('InventoryColumnFilter')?'popup':'component'},AbortController,Date,Set,URL,Intl,window:{setInterval:()=>1,clearInterval(){},addEventListener(){},removeEventListener(){}},document:{visibilityState:'visible',addEventListener(){},removeEventListener(){}}};
vm.runInNewContext(compile('apps/admin/src/pages/Inventory.tsx'),context);
let me={role:'admin',id:'AA',code:'AA'};
function render(){cursor=0;dirty=false;tree=context.exports.default({me});pending.splice(0).forEach(fn=>fn());}
async function settle(){for(let i=0;i<12;i++){if(dirty)render();await Promise.resolve();}}
function all(n,out=[]){if(!n||typeof n!=='object')return out;if(Array.isArray(n)){n.forEach(v=>all(v,out));return out;}out.push(n);all(n.props?.children,out);return out;}
(async()=>{
 await settle();
 assert(all(tree).some(n=>n.props?.role==='table'&&n.props.className==='approved-inventory'),'Show first batch while remaining rows load');
 const purchaseLink=all(tree).find(n=>n.type==='a'&&n.props['aria-label']===row.sku+'の仕入先の商品ページを開く');assert(purchaseLink);assert.equal(purchaseLink.props.href,row.marketplace_url);assert(purchaseLink.props.className.includes('inline-reference-link'));assert.equal(purchaseLink.props.target,'_blank');assert.equal(purchaseLink.props.rel,'noopener noreferrer');
 const amazonLink=all(tree).find(n=>n.type==='a'&&n.props['aria-label']===row.asin+'をAmazonで開く');assert(amazonLink);assert.equal(amazonLink.props.href,'https://www.amazon.co.jp/dp/'+row.asin);assert(amazonLink.props.className.includes('inline-reference-link'));assert.equal(amazonLink.props.target,'_blank');
 all(tree).find(n=>n.type==='button'&&n.props.title==='商品IDをクリックして編集').props.onClick();await settle();const idEditor=all(tree).find(n=>n.props?.field==='marketplace_item_id');assert.equal(idEditor.props.item.id,row.id);idEditor.props.onClose();await settle();
 assert(!all(tree).some(n=>n.type==='button'&&['一覧をCSV','再読込'].includes(n.props.children)),'Requested inventory export and reload controls are absent');
 initialRead=false;dirty=true;await settle();
 const commentHeadings=all(tree).filter(n=>n.type==='button'&&['仕入担当者からのコメントのフィルター','納品担当者からのコメントのフィルター'].includes(n.props['aria-label']));assert.equal(commentHeadings[0].props['aria-label'],'仕入担当者からのコメントのフィルター');
 const commentButtons=all(tree).filter(n=>n.type==='button'&&n.props.className==='inventory-comment');assert.equal(commentButtons.length,6);
 commentButtons[0].props.onClick();await settle();let memoEditor=all(tree).find(n=>n.props?.field==='memo');assert.equal(memoEditor.props.item.memo,row.memo);memoEditor.props.onClose();await settle();
 commentButtons[4].props.onClick();await settle();memoEditor=all(tree).find(n=>n.props?.field==='memo');assert.equal(memoEditor.props.item.memo,null);memoEditor.props.onClose();await settle();
 commentButtons[1].props.onClick();await settle();assert(all(tree).some(n=>n.type==='p'&&n.props.children===row.latest_comment));
 all(tree).find(n=>n.type==='button'&&n.props.children==='閉じる').props.onClick();await settle();
 const selector=()=>all(tree).find(n=>n.props?.['aria-label']==='検索項目');
 assert.equal(selector().props.value,'serial');
 assert.deepEqual(all(selector()).filter(n=>n.type==='option').map(n=>n.props.children),['通番号','SKU','型番','付属品名','ASIN','商品ID','追跡番号']);
 assert(!all(tree).some(n=>n.type==='details'&&n.props.className==='inventory-filter-dropdown'));
 for(const field of search.exports.inventorySearchFields){selector().props.onChange({target:{value:field.value}});await settle();assert.equal(lastRequest.queryField,field.value);assert.equal(all(tree).find(n=>n.props?.['aria-label']==='在庫を検索').props.placeholder,'検索');}
 const stateFilter=()=>all(tree).find(n=>n.type==='state-filter');
 assert.deepEqual(Array.from(stateFilter().props.purchaser.options,p=>p.id),['osabe','ishijima']);
 stateFilter().props.purchaser.onChange(['ishijima']);await settle();assert.deepEqual(Array.from(lastRequest.purchaserIds),['ishijima']);
 assert(stateFilter());assert(!all(tree).some(n=>['仕入先フィルター','販売先フィルター','販売状態フィルター'].includes(n.props?.['aria-label'])));
 stateFilter().props.onChange({marketplace:['Amazon返品'],sales_channel:['FBA'],status:['受取前']});await settle();assert.equal(all(tree).find(n=>n.props?.role==='table'&&n.props.className==='approved-inventory').props['aria-rowcount'],4);
 stateFilter().props.onChange({marketplace:['Amazon返品'],sales_channel:['自己発送'],status:['受取前']});await settle();assert.equal(all(tree).find(n=>n.props?.role==='table'&&n.props.className==='approved-inventory').props['aria-rowcount'],1);
 all(tree).find(n=>n.type==='button'&&n.props.children==='全て解除').props.onClick();await settle();assert.equal(Object.keys(stateFilter().props.value).length,0);
 const accessoryRow=all(tree).find(n=>n.props?.role==='row'&&all(n).some(c=>c.type==='button'&&c.props.children===accessory.sku));
 const saleCell=all(accessoryRow).filter(n=>n.props?.role==='cell')[5];
 const moneyButtons=all(saleCell).filter(n=>n.type==='button').slice(-2);
 assert.deepEqual(moneyButtons.map(n=>n.props.children),['200','150']);
 moneyButtons[0].props.onClick();await settle();
 const editor=all(tree).find(n=>n.props?.field==='sold_price');
 assert.equal(editor.props.item.sold_price,200);assert.equal(editor.props.item.payout_amount,150);
 editor.props.onClose();await settle();
 all(accessoryRow).find(n=>n.props?.title==='商品情報編集').props.onClick();await settle();
 const fullEditor=all(tree).find(n=>n.props?.item?.id==='2'&&n.props.onClose&&!n.props.field);
 assert.equal(fullEditor.props.item.sold_price,200);assert.equal(fullEditor.props.item.payout_amount,150);
 fullEditor.props.onClose();await settle();
 const heading=all(tree).find(n=>n.props?.['aria-label']==='Amazon返金額のフィルター');assert(heading);
 heading.props.onClick({currentTarget:{}});await settle();all(tree).find(n=>n.type==='popup').props.onApply(f(null,'-2000','-1'));await settle();
 assert.equal(all(tree).find(n=>n.props?.role==='table'&&n.props.className==='approved-inventory').props['aria-rowcount'],3);
 all(tree).find(n=>n.props?.['aria-label']==='Amazon返金額のフィルター').props.onClick({currentTarget:{}});await settle();all(tree).find(n=>n.type==='popup').props.onApply(f([]));await settle();
 assert.equal(all(tree).find(n=>n.props?.role==='table'&&n.props.className==='approved-inventory').props['aria-rowcount'],1,'Keep headings with zero matching rows');
 selector().props.onChange({target:{value:'serial'}});await settle();
 all(tree).find(n=>n.props?.['aria-label']==='在庫を検索').props.onChange({target:{value:'search'}});await settle();
 selector().props.onChange({target:{value:'model'}});await settle();assert.equal(lastRequest.queryField,'model');assert.equal(lastRequest.query,'search','検索項目を切り替えても入力した文字は残す');assert.equal(all(tree).find(n=>n.props?.['aria-label']==='在庫を検索').props.value,'search');selector().props.onChange({target:{value:'serial'}});await settle();
 all(tree).find(n=>n.type==='button'&&n.props.children==='全て解除').props.onClick();await settle();
 assert.equal(lastRequest.queryField,'serial');assert.equal(selector().props.value,'serial');
 assert.equal(lastRequest.query,'');assert.equal(lastRequest.statuses,undefined);assert.equal(lastRequest.delivererIds.length,0);assert.equal(lastRequest.from,'');assert.equal(lastRequest.to,'');
 assert.equal(all(tree).find(n=>n.props?.role==='table'&&n.props.className==='approved-inventory').props['aria-rowcount'],4);
 const assignee=all(tree).find(n=>n.type==='state-filter').props.assignee;assert(assignee,'AA management has the assignee filter');assignee.onChange(['II','LL']);await settle();assert.deepEqual(Array.from(lastRequest.delivererIds),['II','LL']);all(tree).find(n=>n.type==='button'&&n.props.children==='全て解除').props.onClick();await settle();assert.equal(lastRequest.delivererIds.length,0);
 for(const identity of [{id:'EE',code:'EE',role:'purchaser'},{id:'XX',code:'XX',role:'admin'}]){me=identity;dirty=true;await settle();assert(stateFilter().props.assignee,'Every management inventory user can filter assignees');stateFilter().props.assignee.onChange(['II','LL']);await settle();assert.deepEqual(Array.from(lastRequest.delivererIds),['II','LL']);all(tree).find(n=>n.type==='button'&&n.props.children==='全て解除').props.onClick();await settle();assert.equal(lastRequest.delivererIds.length,0);}
 console.log('34 headings, combined filters, signed ranges, dates, empty values, all fetched rows, zero-match recovery and clear-all UI passed');
})().catch(e=>{console.error(e);process.exitCode=1;});

for(const returned of [{...row,status:'返品処理',days_in_stock:100,days_to_sell:50},{...row,status:'返品処理',product_sold_on:'2026-10-20',purchased_at:'2026-10-01'}]){assert.equal(filters.exports.saleDays(returned),null);assert.equal(filters.exports.inventoryColumns.sold_days.value(returned),null);assert.equal(apply([returned],{sold_days:f(null,'1','200')}).length,0);}
assert.equal(filters.exports.saleDays({...row,status:'出品中',sold_on:null,days_in_stock:10}),10);
assert.equal(filters.exports.saleDays({...row,status:'販売済',sold_on:'2026-10-20',purchased_at:'2026-10-01'}),19);
