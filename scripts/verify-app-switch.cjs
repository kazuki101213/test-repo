const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),assert=require('node:assert/strict');
const compile=file=>ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
const jsx=(type,props)=>({type,props});
function all(n,out=[]){if(Array.isArray(n))n.forEach(v=>all(v,out));else if(n&&typeof n==='object'){out.push(n);all(n.props?.children,out)}return out}
function text(n){return n==null?'':Array.isArray(n)?n.map(text).join(''):typeof n==='object'?text(n.props?.children):String(n)}
const storage=new Map(),history=[],destinations=[];let reloads=0;
const location={href:'https://test-repo-delivery.vercel.app/?v=keep&taskKind=invoice&itemId=old&invoiceMonth=2026-10&invoiceId=old#bid-calculator',reload(){reloads++},assign:url=>destinations.push(url)};
const ctx={exports:{},URL,URLSearchParams,document:{documentElement:{dataset:{appHost:'unified'}}},window:{location,history:{replaceState:(_a,_b,url)=>history.push(url)},sessionStorage:{setItem:(k,v)=>storage.set(k,v),getItem:k=>storage.get(k)??null,removeItem:k=>storage.delete(k)}}};
vm.runInNewContext(compile('packages/shared/src/applicationSwitch.ts'),ctx);const access=ctx.exports;
for(const role of ['admin','purchaser','deliverer']){assert.equal(access.canOpenManagement({role}),role!=='deliverer');for(const page of ['dashboard','inventory','spares','expenses','products','ledger'])assert.equal(access.canOpenManagementPage({role},page),role==='admin'||role==='purchaser'&&['inventory','spares'].includes(page))}
assert.equal(access.initialApplication('','','management'),'management');assert.equal(access.initialApplication('?itemId=x','','management'),'delivery');assert.equal(access.initialApplication('?taskKind=invoice','','delivery'),'management');assert.equal(access.initialApplication('','#bid-calculator','management'),'delivery');assert.equal(access.initialApplication('?setup=1','','management'),'delivery');
assert.equal(access.initialApplication('?taskKind=sale&itemId=x','','delivery'),'management');
assert.equal(access.initialApplication('?invoiceId=approved&invoiceMonth=2026-10','','management'),'delivery');
const osabe={code:'AA',role:'admin'};
assert(access.opensManagementByDefault(osabe,'','',null));
assert(!access.opensManagementByDefault(osabe,'?itemId=product','',null));
assert(!access.opensManagementByDefault(osabe,'','','delivery'));
assert(!access.opensManagementByDefault({code:'ZZ',role:'admin'},'','',null));
// 3アプリ化 第3段階：持ち主の印で決める。印の列が無いDBでは今までどおり AA。
assert(access.opensManagementByDefault({code:'II',role:'admin',is_owner:true},'','',null),'お二人のアプリでは本人が持ち主');
assert(!access.opensManagementByDefault({code:'AA',role:'admin',is_owner:false},'','',null),'印が外れていればAAでも持ち主ではない');
assert(access.isAppOwner({code:'AA'}) && !access.isAppOwner({code:'II'}),'印の列が無いときはAAだけ');
storage.set(access.applicationModeKey,'delivery');
access.resetApplicationChoiceForLogin();
assert.equal(storage.get(access.applicationModeKey),undefined);
access.switchApplication('management');assert.equal(reloads,1);assert.equal(storage.get(access.applicationModeKey),'management');assert.equal(history[0],'/?v=keep');assert.equal(destinations.length,0,'Unified switch retains the delivery origin and path');
ctx.document.documentElement.dataset.appHost='';access.switchApplication('delivery');assert.equal(destinations[0],'https://test-repo-delivery.vercel.app/');
async function mount(role,kind){let hooks=[],cursor=0,pending=[],dirty=true,tree,switched=[];const session={user:{id:'fixture'},staff:{id:'fixture',code:role==='admin'?'AA':role==='purchaser'?'EE':'DD',name:'検証',role}};
const react={lazy:()=> 'BidCalculator',Suspense:'Suspense',useState(initial){const n=cursor++;hooks[n]??={value:typeof initial==='function'?initial():initial};return[hooks[n].value,v=>{hooks[n].value=typeof v==='function'?v(hooks[n].value):v;dirty=true}]},useEffect(fn,deps){const n=cursor++,old=hooks[n];if(!old||deps.some((v,i)=>v!==old.deps[i])){old?.cleanup?.();const entry=hooks[n]={deps};pending.push(()=>entry.cleanup=fn())}}};
const w={location:{hash:'',pathname:'/',search:''},history:{pushState(){},replaceState(){}},sessionStorage:{getItem:()=> 'delivery'},addEventListener(){},removeEventListener(){},confirm:()=>false};
const notices={exports:{},URLSearchParams};
vm.runInNewContext(compile('apps/admin/src/taskNotice.ts'),notices);
const expandKept=n=>!n||typeof n!=='object'?n:Array.isArray(n)?n.map(expandKept):n.type==='KeptPages'?expandKept(n.props.pages[n.props.active]()):{...n,props:{...n.props,children:expandKept(n.props?.children)}};
const mocks={exports:{},history:w.history,window:w,location:w.location,URLSearchParams,require:name=>name==='./components/KeptPages'?{__esModule:true,default:'KeptPages'}:name==='react'?react:name==='react/jsx-runtime'?{jsx,jsxs:jsx}:name==='@bussan/shared'?{...access,loadShopsProducts:async()=>false,getSupabase:()=>({rpc:async name=>{assert.equal(name,'bid_days_off_overview');assert.equal(role,'admin','作業日の一覧は管理者だけが読む');return{data:[{staff_id:'mm'}],error:null}}}),loadSession:async()=>session,staffDisplayName:()=>session.staff.name,switchApplication:mode=>switched.push(mode)}:name==='./taskNotice'?notices.exports:name.endsWith('useCompactBidViewport')?{useCompactBidViewport:()=>false}:name==='./outsourced'?{hasVisibleOutsourcedAccount:async()=>false}:name.endsWith('.css')?{}:{__esModule:true,default:name.split('/').at(-1)}};
vm.runInNewContext(compile('apps/'+kind+'/src/App.tsx'),mocks);
async function settle(){for(let n=0;n<40;n++){if(dirty){cursor=0;dirty=false;tree=expandKept(mocks.exports.default());pending.splice(0).forEach(fn=>fn())}await Promise.resolve()}}
await settle();
if(kind==='admin'&&role!=='deliverer'){
 const navigation=label=>all(tree).find(n=>n.type==='nav'&&n.props['aria-label']===label);
 const pages=()=>all(navigation('管理アプリのメニュー')).filter(n=>n.type==='button');
 const stockPages=()=>all(navigation('在庫の切り替え')).filter(n=>n.type==='button');
 const active=buttons=>buttons.filter(n=>n.props['aria-current']==='page').map(text);
 assert.deepEqual(pages().map(text),role==='admin'?['ダッシュボード','在庫','経費','商品リスト','古物台帳']:['在庫']);
 assert.deepEqual(stockPages().map(text),role==='admin'?[]:['在庫','予備']);
 pages().find(n=>text(n)==='在庫').props.onClick();await settle();assert(all(tree).some(n=>n.type==='Inventory'));
 const stockLabels=role==='admin'?['在庫','予備','FBA納品']:['在庫','予備'];
 assert.deepEqual(stockPages().map(text),stockLabels);
 assert.deepEqual(active(stockPages()),['在庫']);
 if(role==='admin'){stockPages().find(n=>text(n)==='FBA納品').props.onClick();await settle();assert(all(tree).some(n=>n.type==='FbaInboundHistory'));assert(!all(tree).some(n=>n.type==='Inventory'));assert.deepEqual(active(pages()),['在庫']);assert.deepEqual(active(stockPages()),['FBA納品']);}
 stockPages().find(n=>text(n)==='予備').props.onClick();await settle();assert(all(tree).some(n=>n.type==='Spares'));
 assert.deepEqual(active(pages()),['在庫']);
 assert.deepEqual(active(stockPages()),['予備']);
 stockPages().find(n=>text(n)==='在庫').props.onClick();await settle();assert(all(tree).some(n=>n.type==='Inventory'));
 if(role==='admin'){
  pages().find(n=>text(n)==='経費').props.onClick();await settle();
  assert(all(tree).some(n=>n.type==='ExpenseList'));
  const actions=all(tree).find(n=>n.props?.className==='app-session-actions');
  assert.deepEqual(all(actions).filter(n=>n.type==='button'||n.type==='p').map(text),['納品アプリへ','更新','ログアウト','検証（管理者）']);
  const expenseStyles=fs.readFileSync('apps/admin/src/components/ExpenseSelection.css','utf8');
  assert.match(expenseStyles,/\.layout:has\(> main > \.kept-page:not\(\[hidden\]\) > \.expense-workspace\) > \.app-navigation-bar\s*\{[^}]*align-self:\s*stretch/);
 }
 all(tree).find(n=>n.type==='button'&&text(n)==='納品アプリへ').props.onClick();assert.deepEqual(switched,['delivery']);
}
if(kind==='admin'&&role==='deliverer'){assert(!all(tree).some(n=>n.type==='nav'));assert(!all(tree).some(n=>n.type==='Inventory'));}
if(kind==='delivery'&&role!=='deliverer'){
 // 2026-12-30：管理者には、担当者だけに出していた「作業日」のタブも出す（見るだけ）。仕入担当者は今までどおり計算ツールだけ。
 all(tree).find(n=>n.type==='button'&&text(n)==='入札計算ツール').props.onClick();await settle();
 const tabs=all(tree).find(n=>n.type==='nav'&&n.props['aria-label']==='入札計算ツールの切り替え');assert.equal(!!tabs,role==='admin');
 if(tabs){all(tabs).find(n=>n.type==='button'&&text(n)==='作業日').props.onClick();await settle();const page=all(tree).find(n=>'workDays' in (n.props??{}));assert.equal(page.props.workDays,true);assert.equal(page.props.admin,true);}
}
if(kind==='delivery'){let button=()=>all(tree).find(n=>n.type==='button'&&text(n)==='管理アプリへ');assert.equal(!!button(),role!=='deliverer');if(role==='purchaser'){all(tree).find(n=>n.type==='button'&&text(n)==='請求書・領収書').props.onClick();await settle();const invoice=()=>all(tree).find(n=>n.type==='Invoices');invoice().props.onNavigationChange('busy');await settle();assert(button().props.disabled);invoice().props.onNavigationChange('dirty');await settle();button().props.onClick();assert.equal(switched.length,0);w.confirm=()=>true;button().props.onClick();assert.deepEqual(switched,['management']);}}}
(async()=>{for(const role of ['admin','purchaser','deliverer']){await mount(role,'admin');await mount(role,'delivery')}console.log('App switch roles, purchaser-only inventory/spares, same URL, notification routing and unsaved invoice guard passed')})().catch(e=>{console.error(e);process.exitCode=1});
