const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),assert=require('node:assert/strict');
const jsx=(type,props)=>({type,props});
function all(n,out=[]){if(Array.isArray(n))n.forEach(v=>all(v,out));else if(n&&typeof n==='object'){out.push(n);all(n.props?.children,out)}return out;}
function text(n){return n==null?'':Array.isArray(n)?n.map(text).join(''):typeof n==='object'?text(n.props?.children):String(n);}
const deleted=[];async function mount(file,props={},mobile=true){let hooks=[],cursor=0,pending=[],dirty=true,tree,scrolls=0,writes=0;
const react={useState(initial){const n=cursor++;hooks[n]??={value:typeof initial==='function'?initial():initial};return[hooks[n].value,v=>{hooks[n].value=typeof v==='function'?v(hooks[n].value):v;dirty=true}]},useRef(value){return hooks[cursor++]??={current:value}},useEffect(fn,deps){const n=cursor++,old=hooks[n];if(!old||deps.some((v,i)=>v!==old.deps[i])){old?.cleanup?.();const entry=hooks[n]={deps};pending.push(()=>entry.cleanup=fn())}}};
const api={fetchExpenses:async()=>[{id:'old',incurred_on:'2026-09-10',category:'固定費',name:'家賃',amount:11880,card_id:null,staff_id:null,memo:null},{id:'old2',incurred_on:'2026-08-10',category:'固定費',name:'家賃',amount:11880,card_id:null,staff_id:null,memo:null},{id:'ai1',incurred_on:'2026-09-26',category:'固定費',name:'OPEN AI',amount:16800,card_id:null,staff_id:null,memo:null},{id:'ai2',incurred_on:'2026-08-10',category:'固定費',name:'OPEN AI',amount:3555,card_id:null,staff_id:null,memo:null}],fetchExpenseDrafts:async()=>[{id:'draft',category:'固定費',name:'家賃',card_id:null,target_month:'2026-10-01'},{id:'ai',category:'固定費',name:'OPEN AI',card_id:null,target_month:'2026-10-01'}],fetchExpenseReimbursements:async()=>[],fetchCards:async()=>[],fetchAmazonUnreflectedPayments:async()=>[{id:'amz',date:'2026-11-11',account:'Amazon2',description:'FBA納品送料',kind:'配送費',amount:-832,currency:'JPY',canReflect:true,partiallyReflected:false},{id:'sale',date:'2026-11-12',account:'Amazon1',description:'Order Payment',kind:'注文に対する支払い',amount:12800,currency:'JPY',canReflect:false,partiallyReflected:false},{id:'debt',date:'2026-11-13',account:'Amazon2',description:'残高不足分の精算',kind:'Amazonへの支払い',amount:832,currency:'JPY',canReflect:true,partiallyReflected:false},{id:'out',date:'2026-11-30',account:'Amazon2',description:'Disbursement',kind:'Transfer',amount:143969,currency:'JPY',canReflect:false,partiallyReflected:false}],deleteExpenseDraft:async id=>{deleted.push(id)},saveExpense:async()=>{writes++;throw Error('Unexpected write')},updateExpense:async()=>{writes++;throw Error('Unexpected write')},updateExpenseField:async()=>{writes++;throw Error('Unexpected write')}};
const mocks={exports:{},Intl,crypto:{randomUUID:()=> 'sample'},window:{confirm:()=>true,matchMedia:()=>({matches:mobile,addEventListener(){},removeEventListener(){}})},require:name=>name==='react'?react:name==='react/jsx-runtime'?{jsx,jsxs:jsx}:name==='@bussan/shared'?{yen:n=>'¥'+n}:name==='../api'?api:name==='../expenses'?{expenseCategories:['固定費','変動費','外注費'],expenseCategoryLabel:v=>v}:{__esModule:true,default:name.split('/').at(-1)}};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText,mocks);
async function settle(){for(let i=0;i<30;i++){if(dirty){cursor=0;dirty=false;tree=mocks.exports.default(props);for(const n of all(tree))if(n.props.ref)n.props.ref.current={scrollIntoView(){scrolls++}};pending.splice(0).forEach(fn=>fn())}await Promise.resolve()}}
await settle();return {nodes:()=>all(tree),settle,writes:()=>writes,scrolls:()=>scrolls};}
(async()=>{
const app=await mount('apps/admin/src/components/ExpenseList.tsx',{revision:0});
const panel=()=>app.nodes().find(n=>n.type==='ExpensePanel');
assert(panel(),'Registration form is always visible');
assert.equal(panel().props.onClose,undefined);
assert(!app.nodes().some(n=>n.type==='button'&&text(n)==='経費登録'),'No toggle button');
const unreflected=app.nodes().find(n=>n.type==='AmazonUnreflectedPayments');assert.deepEqual(unreflected.props.drafts.map(d=>[d.name,d.amount]),[['家賃',11880],['OPEN AI',null]],'Fixed amounts are prefilled; exchange-rate amounts are not');assert(!app.nodes().some(n=>n.props?.['aria-label']==='家賃の金額と日付を入力'),'Drafts are not in the expense column');unreflected.props.onDraft(unreflected.props.drafts[0]);await app.settle();
assert.equal(panel().props.template.month,'2026-10');
assert.equal(panel().props.template.name,'家賃');assert.equal(panel().props.template.amount,11880);
panel().props.onBusyChange(true);await app.settle();panel().props.onClose();await app.settle();assert(panel().props.template,'Busy draft remains');
panel().props.onBusyChange(false);await app.settle();panel().props.onClose();await app.settle();assert(panel());assert.equal(panel().props.template,undefined);assert.equal(app.writes(),0);
const form=await mount('apps/admin/src/components/ExpensePanel.tsx',{onSaved(){},onBusyChange(){}});
assert.equal(form.scrolls(),0,'Always-visible mobile form does not force page scroll');
assert(form.nodes().some(n=>n.type==='button'&&text(n)==='経費登録'));
const draft=await mount('apps/admin/src/components/ExpensePanel.tsx',{onSaved(){},onBusyChange(){},template:{id:'draft',month:'2026-10',name:'家賃',category:'固定費',card_id:null}});
assert.equal(draft.scrolls(),1,'Selecting a draft brings the form into view');
assert.equal(form.writes(),0);console.log('PASS: persistent registration, no toggle or initial scroll, draft selection and busy guard, no writes');
let refreshed=0,opened=null;
const list=await mount('apps/admin/src/components/AmazonUnreflectedPayments.tsx',{onReflected(){refreshed++},onDraft(r){opened=r},drafts:[{id:'draft',category:'固定費',name:'familia会費',card_id:null,target_month:'2026-11-01',amount:11880}]});
assert(list.nodes().some(n=>n.type==='h3'&&text(n)==='未反映分'));
assert.equal(list.nodes().filter(n=>n.type==='ul').length,1,'Drafts and Amazon rows share one scroll list');
const items=list.nodes().filter(n=>n.type==='li');assert.equal(items.length,3);
assert(text(items[2]).includes('反映するとアメックスカードの決済になります。')&&!text(items[2]).includes('区分')&&!text(items[2]).includes('残高が0に戻った'),'Settlement row shows only the short note (2026-12-04)');
assert(!items.some(n=>text(n).includes('Amazonから口座への入金')||text(n).includes('Disbursement')),'Bank payouts are handled in Amazon payments, not the expense screen (2026-12-04)');
assert(!items.some(n=>text(n).includes('Order Payment')),'Order Payment is sales, not shown on the expense screen (2026-12-04)');
assert(text(items[0]).includes('familia会費')&&text(items[0]).includes('11,880円'));
assert(text(items[1]).includes('Amazon2売上金'),'Amazon rows show which sales balance (2026-12-04)');
const btns=all(items[0]).filter(n=>n.type==='button');assert.deepEqual(btns.map(text),['編集','削除']);
btns[0].props.onClick();assert.equal(opened.name,'familia会費');
await btns[1].props.onClick();await list.settle();assert.deepEqual(deleted,['draft']);assert.equal(refreshed,1);
console.log('PASS: drafts share the 未反映分 list with 編集/削除');
})().catch(e=>{console.error(e);process.exitCode=1});
