const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),assert=require('node:assert/strict');
const compile=p=>ts.transpileModule(fs.readFileSync(p,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const taskLinks=require('./task-product-links.cjs'),links=taskLinks.taskProductLinks((type,props)=>({type,props})),jsx=links.jsx;
function all(node,out=[]){if(!node||typeof node!=='object')return out;if(Array.isArray(node)){node.forEach(value=>all(value,out));return out;}out.push(node);all(node.props?.children,out);return out;}
const switchModule={exports:{},require:()=>({}),URLSearchParams};vm.runInNewContext(compile('packages/shared/src/applicationSwitch.ts'),switchModule);
const inventory={exports:{}};vm.runInNewContext(compile('apps/admin/src/inventory.ts'),inventory);
const origin='https://test-repo-delivery.vercel.app/';
const workflow={exports:{}};vm.runInNewContext(compile('packages/shared/src/workflow.ts'),workflow);
const productModel={exports:{}};vm.runInNewContext(compile('packages/shared/src/productModel.ts'),productModel);
const workAge={exports:{}};vm.runInNewContext(compile('packages/shared/src/workAge.ts'),workAge);
const now=Date.parse('2026-11-13T03:00:00Z'),day=24*60*60*1000;
async function render(file,resources,products=[],props={},reads=[],imports={}){
 let cursor=0,hooks=[],pending=[],dirty=true,tree;
 const react={useState(initial){const n=cursor++;hooks[n]??={value:typeof initial==='function'?initial():initial};return[hooks[n].value,value=>{hooks[n].value=typeof value==='function'?value(hooks[n].value):value;dirty=true;}];},useRef(value){return hooks[cursor++]??={current:value};},useEffect(fn,deps){const n=cursor++,old=hooks[n];if(!old||deps.some((value,index)=>value!==old.deps[index])){old?.cleanup?.();const hook=hooks[n]={deps};pending.push(()=>hook.cleanup=fn());}}};
 const shared={siteDisplayName:v=>v==='ヤフフリ'||v==='PayPayフリマ'?'Yahoo!フリマ':v??'',withTaskPurchaseProducts:taskLinks.withTaskPurchaseProducts,...workflow.exports,...workAge.exports,...productModel.exports,staffDisplayName:name=>name,yen:value=>String(value),readResourceSnapshot:async name=>{reads.push(name);return resources[name]??[];},getSupabase:()=>({from:table=>{assert.equal(table,'items');const q={select:fields=>{assert(['id,marketplace_item_id,marketplace,marketplace_url','id,marketplace,marketplace_item_id,marketplace_url'].includes(fields));return q;},in:(key,ids)=>{assert.equal(key,'id');assert(ids.length<=200);return Promise.resolve({data:products.filter(row=>ids.includes(row.id)),error:null});}};return q;}})};
 const context={exports:{},require:name=>name==='react'?react:name==='react/jsx-runtime'?{jsx,jsxs:jsx}:name==='react-dom'?{createPortal:node=>node}:name==='@bussan/shared'?{...shared,...require('./poll-while-in-use-module.cjs')(()=>context.window)}:name==='./TaskProductLinks'?links.module:name==='./TaskConfirmation'?{useTaskConfirmation:()=>({ask(){},pending:false,confirmation:null})}:name==='../inventory'?inventory.exports:name==='../appUrls'?{deliveryAppUrl:origin}:name==='../taskNotice'?{adminTaskNotice:()=>null}:name==='../purchaseUrl'?{purchaseItemUrl:()=>null}:{},document:{visibilityState:'visible',addEventListener(){},removeEventListener(){}},window:{setInterval:()=>1,clearInterval(){},addEventListener(){},removeEventListener(){}}};
 const originalRequire=context.require;context.require=name=>imports[name]??originalRequire(name);
 context.Date={now:()=>now,parse:Date.parse};
 vm.runInNewContext(compile(file),context);
 for(let n=0;n<50;n++){if(dirty){cursor=0;dirty=false;tree=context.exports.default({staff:{id:'admin',role:'admin'},...props});pending.splice(0).forEach(fn=>fn());}await Promise.resolve();}
 hooks.forEach(hook=>hook?.cleanup?.());return all(tree);
}
function inventoryLink(nodes,label,item){
 const link=nodes.find(node=>node.type==='a'&&node.props['aria-label']===label);assert(link,label);
 const url=new URL(link.props.href);assert.equal(url.origin,new URL(origin).origin);assert.equal(url.searchParams.get('itemId'),item);assert.equal(url.searchParams.get('taskKind'),null);
 assert.equal(switchModule.exports.initialApplication(url.search,url.hash,'management'),'delivery','Link opens inventory even when management mode was selected');
 assert.equal(link.props.target,'_blank');assert.equal(link.props.rel,'noopener noreferrer');
}
(async()=>{
 const listingId='11111111-1111-4111-8111-111111111111';
 const listingNodes=await render('apps/admin/src/components/PhotoReviewTasks.tsx',{listing_tasks:[{id:'mercari-item',lot_seq:1856,sku:'1856b-EE',sales_channel:'メルカリ',created_at:new Date(now-7*day).toISOString()},{id:listingId,lot_seq:2395,sku:'2395-EE',sales_channel:'ヤフオク',created_at:new Date(now-10*day).toISOString()}]},[{id:listingId,marketplace_item_id:'m1245892718'},{id:'mercari-item',marketplace_item_id:'m987654321'}]);
 inventoryLink(listingNodes,'出品する商品の在庫を開く',listingId);
 const text=n=>n==null?'':Array.isArray(n)?n.map(text).join(''):typeof n==='object'?text(n.props?.children):String(n);
 const details=listingNodes.filter(n=>n.props?.className==='task-action-details listing-task-details');
 assert.deepEqual(JSON.parse(JSON.stringify(details.map(n=>n.props.children.filter(v=>typeof v==='object').map(text)))),[['ヤフオク出品(8日経過)','【2395】【m1245892718】','2395-EE'],['メルカリ出品(5日経過)','【1856b】【m987654321】','1856b-EE']]);
 const mercariLink=details[1].props.children.find(n=>n?.props?.className==='task-id-line').props.children.find(n=>n?.type==='a');assert.equal(new URL(mercariLink.props.href).searchParams.get('itemId'),'mercari-item');
 const many=Array.from({length:201},(_,n)=>({id:'task'+n,lot_seq:n,sku:'SKU'+n,sales_channel:'ヤフオク'}));
 const manyNodes=await render('apps/admin/src/components/PhotoReviewTasks.tsx',{listing_tasks:many},many.map(t=>({id:t.id,marketplace_item_id:'ID'+t.id})));
 assert.equal(manyNodes.filter(n=>n.props?.className==='task-action-details listing-task-details').length,201,'All task IDs survive bounded query batches');
 const channels=['メルカリ','ヤフオク','自己発送','FBA'];
 const photoNodes=await render('apps/admin/src/components/PhotoReviewTasks.tsx',{photo_reviews:channels.map((sales_channel,n)=>({id:'review'+n,item_id:'review'+n,submitted_at:'2026-10-19',exported_photo_count:8,item:{id:'review'+n,sku:'250'+n+'-SKU',lot_seq:2500+n,title:'写真商品',sales_channel}}))});
 for(const channel of channels)assert(photoNodes.some(n=>n.type==='strong'&&text(n)==='写真確認（'+channel+'販売用）'),'Photo review retains actual '+channel+' channel through reference hydration');
 const splitResources={listing_tasks:[{id:listingId,sku:'2395-EE',lot_seq:2395,sales_channel:'メルカリ'}],photo_reviews:[{id:'review',item_id:'review',submitted_at:'2026-10-19',exported_photo_count:1,item:{id:'review',sku:'2500-SKU',lot_seq:2500,title:'写真商品',sales_channel:'メルカリ'}}]};
 for(const mode of ['photos','listing']){
  const reads=[];const nodes=await render('apps/admin/src/components/PhotoReviewTasks.tsx',splitResources,[],{mode},reads);
  assert.deepEqual(reads,[mode==='photos'?'photo_reviews':'listing_tasks'],'Split cards fetch only their own resource');
  assert.equal(nodes.filter(n=>n.props?.className==='admin-task-card admin-simple-task admin-photo-task').length,mode==='photos'?1:0);
  assert.equal(nodes.filter(n=>n.props?.className==='task-action-details listing-task-details').length,mode==='listing'?1:0);
 }
 const childNames=['PhotoReviewTasks','PackingPhotoTasks','MalfunctionTasks','ShippingReminderTasks','SpareShippingTasks','ReceiptEvaluationTasks'];
 const childStubs=Object.fromEntries(childNames.map(name=>['./'+name,{default:Object.defineProperty(()=>null,'name',{value:name})}]));
 const dashboard=await render('apps/admin/src/components/InvoiceTasks.tsx',{invoice_tasks:[{id:'invoice',name:'担当者',month:'2026-10',updated:'2026-10-28',invoice:{total:100,delivery_invoice_approvals:null}}]},[],{},[],childStubs);
 const taskOrder=dashboard.flatMap(n=>n.type==='strong'&&n.props.children==='請求書'?['invoice']:typeof n.type==='function'&&childNames.includes(n.type.name)?[n.type.name==='PhotoReviewTasks'?n.props.mode:n.type.name==='ShippingReminderTasks'&&n.props.kind==='inspection'?'inspection':n.type.name]:[]);
 assert.deepEqual(taskOrder,['invoice','photos','PackingPhotoTasks','MalfunctionTasks','inspection','listing','ShippingReminderTasks','SpareShippingTasks','ReceiptEvaluationTasks'],'All task categories follow the requested order (spare receipts last)');
 const shippingNodes=await render('apps/admin/src/components/ShippingReminderTasks.tsx',{admin_shipping_tasks:['メルカリ','ヤフオク','自己発送'].map((sales_channel,n)=>({id:'shipping'+n,item_id:'stock'+n,sku:(2500+n)+'-SHIPPING',lot_seq:2500+n,sales_channel,marketplace_item_id:'product'+n}))});
 inventoryLink(shippingNodes,'発送する商品の在庫を開く','stock0');
 for(const channel of ['メルカリ','ヤフオク','自己発送'])assert(shippingNodes.some(n=>n.type==='strong'&&text(n)===channel+'発送(24時間経過)'));
 assert.equal(shippingNodes.filter(n=>n.type==='a'&&n.props.children==='確認').length,3,'Shipping reminders open the existing shipping flow');
 const inspectionRows=[3*day,4*day-1,4*day,5*day].map((age,index)=>({id:'inspect'+(index+1),item_id:'inspect'+(index+1),sku:'2500-INSPECTION',lot_seq:2500,sales_channel:'FBA2',marketplace:'ヤフオク',purchase_account_label:'ヤフオク1',marketplace_item_id:'product1',model_no:'BDZ-ZW1700',created_at:new Date(now-age).toISOString(),waiting_for_parts:index>=2}));
 const inspectionNodes=await render('apps/admin/src/components/ShippingReminderTasks.tsx',{admin_inspection_tasks:inspectionRows},[],{kind:'inspection'});
 inventoryLink(inspectionNodes,'動作確認する商品の在庫を開く','inspect4');
 assert.deepEqual(inspectionNodes.filter(n=>n.type==='strong').map(text),[
  '動作確認ヤフオク1(4日経過)※','動作確認ヤフオク1(3日経過)※','動作確認ヤフオク1(2日経過)',
 ]);
 assert(inspectionNodes.some(n=>n.type==='small'&&text(n)==='BDZ-ZW1700、2500-INSPECTION'));
 // 2026-12-06 同じ番号（2500）の動作確認は1枚のカードにまとめ、見出しを仕入れ先ごとに並べる。
 assert.equal(inspectionNodes.filter(n=>n.type==='a'&&n.props.children==='確認').length,1);
 assert.equal(inspectionNodes.filter(n=>n.type==='li').length,1);
 const accessoryNodes=await render('apps/admin/src/components/ShippingReminderTasks.tsx',{admin_inspection_tasks:[{id:'accessory',item_id:'accessory',action_item_id:'body',sku:'2500-ACCESSORY',lot_seq:2500,marketplace:'メルカリ',title:'リモコン',waiting_for_parts:true}]},[],{kind:'inspection'});
 inventoryLink(accessoryNodes,'動作確認する商品の在庫を開く','accessory');
 assert(accessoryNodes.some(n=>n.type==='strong'&&text(n)==='動作確認メルカリ(2日経過)※'));
 assert(accessoryNodes.some(n=>n.type==='small'&&text(n)==='リモコン、2500-ACCESSORY'));
 assert.equal(new URL(accessoryNodes.find(n=>n.type==='a'&&n.props.children==='確認').props.href).searchParams.get('itemId'),'body');
 // 2026-12-31 本体とリモコンは別々の確認。片方が残っている間は、済んだ方も「検品済み」と付けて同じカードに出す。
 const pairNodes=await render('apps/admin/src/components/ShippingReminderTasks.tsx',{admin_inspection_tasks:[
  {id:'body',item_id:'body',action_item_id:'body',sku:'2681-BODY',lot_seq:2681,marketplace:'ヤフオク',purchase_account_label:'ヤフオク1',model_no:'BDZ-1',created_at:new Date(now-9*day).toISOString(),inspection_done:true,waiting_for_parts:true},
  {id:'remote',item_id:'remote',action_item_id:'body',sku:'2681-REMOTE',lot_seq:2681,marketplace:'メルカリ',purchase_account_label:'メルカリ2',title:'リモコン',created_at:new Date(now-5*day).toISOString(),inspection_done:false,waiting_for_parts:false}]},[],{kind:'inspection'});
 assert.deepEqual(pairNodes.filter(n=>n.type==='strong').map(text),['動作確認メルカリ2(4日経過)','動作確認ヤフオク1(検品済み)']);
 assert.deepEqual(pairNodes.filter(n=>n.type==='small').map(text),['リモコン、2681-REMOTE（未検品）','BDZ-1、2681-BODY（検品済み）']);
 assert.equal(pairNodes.filter(n=>n.type==='li').length,1,'Body and remote stay on one card');
 assert.equal(new URL(pairNodes.find(n=>n.type==='a'&&n.props.children==='確認').props.href).searchParams.get('itemId'),'body');
 const newerNodes=await render('apps/admin/src/components/ShippingReminderTasks.tsx',{admin_inspection_tasks:[
  {id:'body',item_id:'body',action_item_id:'body',sku:'2722-BODY',lot_seq:2722,marketplace:'メルカリ',purchase_account_label:'メルカリ2',model_no:'BDZ-1',created_at:new Date(now-4*day).toISOString(),inspection_done:false},
  {id:'remote',item_id:'remote',action_item_id:'body',sku:'2722-REMOTE',lot_seq:2722,marketplace:'ヤフオク',purchase_account_label:'ヤフオク1',title:'リモコン',created_at:new Date(now-1.5*day).toISOString(),inspection_done:false}]},[],{kind:'inspection'});
 assert.deepEqual(newerNodes.filter(n=>n.type==='strong').map(text),['動作確認メルカリ2(3日経過)','動作確認ヤフオク1(0日経過)']);
 const itemId='22222222-2222-4222-8222-222222222222';
 const actionNodes=await render('apps/admin/src/components/MalfunctionTasks.tsx',{malfunctions:['動作不良','Amazon補填申請中'].map((status,n)=>({id:'report'+n,status,sku:(2400+n)+'b-REPORT',lot_seq:2400+n,title:'報告商品',asin:null,marketplace_item_id:'report-product-'+n,people:[],malfunction_reported_at:'2026-10-18T01:00:00Z',malfunction_comment:'報告内容'})),actions:[{id:'different-comment-id',item_id:itemId,task_kind:'SONY◯ヤフオク',sku:'auction',created_at:'2026-10-18'},{id:'supplier-task',item_id:'supplier-item',task_kind:'仕入先確認',lot_seq:2395,marketplace_item_id:'mSUPPLIER',sku:'2395b-SUPPLIER',created_at:'2026-10-18'}]});
 assert(!actionNodes.some(n=>n.props?.id==='admin-action-different-comment-id'),'Obsolete Yahoo sale card is hidden');
 for(let n=0;n<2;n++){
  const report=actionNodes.find(node=>node.props?.id==='admin-malfunction-report'+n);assert(report,'Original malfunction/damage report card remains');
  const fields=all(report).find(node=>node.props?.className==='task-action-details malfunction-report-details');assert(fields);
  assert.deepEqual(JSON.parse(JSON.stringify(fields.props.children.filter(v=>typeof v==='object').map(text))),[['動作不良','【'+(2400+n)+'b】','【report-product-'+n+'】',(2400+n)+'b-REPORT']][0]);
  inventoryLink(all(report),'報告商品の在庫を開く','report'+n);
  assert(!all(report).some(node=>node.type==='details'),'Report details removed as requested');
  if(n===0){const conversation=all(report).filter(node=>typeof node.type==='function'&&node.props.item?.id==='report0');assert.equal(conversation.length,1,'One conversation renders actual history, without duplicate fetches');const buttons=all(conversation[0].props.actions).filter(node=>node.type==='button');assert.deepEqual(Array.from(buttons,node=>node.props['data-action']),['supplier_check','send_back','complete_malfunction_task']);assert.equal(text(buttons.at(-1)),'完了');}
  if(n===1){const conversation=all(report).filter(node=>typeof node.type==='function'&&node.props.item?.id==='report1');assert.equal(conversation.length,1,'Damage reports expose the same Yahoo instruction conversation');const buttons=all(conversation[0].props.actions).filter(node=>node.type==='button');assert.deepEqual(Array.from(buttons,n=>n.props['data-action']),['complete_compensation_report','send_back']);assert.deepEqual(Array.from(buttons,n=>text(n)),['完了','差し戻し']);assert(buttons.every(n=>n.props['data-direction']==='back'));}
  assert(all(report).some(node=>node.props?.className==='malfunction-report-message'&&text(node)==='報告内容'),'Original report message remains');
 }
 assert(!actionNodes.some(n=>n.props?.id==='admin-action-supplier-task'),'Supplier confirmation does not add a separate action card');
 console.log('PASS: listing IDs/SKUs and links, bounded reads, photo review sales channels, original reports retained without duplicate supplier action cards');
})().catch(error=>{console.error(error);process.exitCode=1;});
