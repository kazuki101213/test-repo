// 2026-12-04：受取評価の遅れの報告を「やること」に出す。遅れ→注意の順で、取引画面へのリンクと理由を出す。
const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),assert=require('node:assert/strict');
function load(file,imports={},extra={}){const c={exports:{},URL,require:id=>imports[id]??{},...extra};vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,c);return c.exports;}
const purchase=load('apps/admin/src/purchaseUrl.ts'),receipt=load('apps/admin/src/receiptEvaluation.ts',{'./purchaseUrl':purchase});
const rows=[{report_date:'2026-12-04',level:'遅れ',reason:'購入から58日経過しておりサイトで確認してください',site:'ヤフオク',item_id:'w1234567890',lots:'2400',days:58,url:null},{report_date:'2026-12-04',level:'注意',reason:'届いていれば評価が必要',site:'Yahoo!フリマ',item_id:'z123',lots:'2573',days:3,url:null}];
let cursor=0,hooks=[],effects=[],tree,calls=[];
const react={useState(v){const n=cursor++;hooks[n]??={value:v};return[hooks[n].value,next=>{hooks[n].value=typeof next==='function'?next(hooks[n].value):next;}];},useEffect(fn,deps){const n=cursor++;if(!hooks[n]){hooks[n]={deps};effects.push(()=>hooks[n].cleanup=fn());}}};
const jsx=(type,props)=>({type,props});
const Component=load('apps/admin/src/components/ReceiptOverdueTasks.tsx',{'react':react,'react/jsx-runtime':{jsx,jsxs:jsx},'@bussan/shared':{getSupabase:()=>({rpc:async name=>{calls.push(name);return{data:rows,error:null};}})},'../errorMessage':load('apps/admin/src/errorMessage.ts'),'../receiptEvaluation':receipt},{document:{visibilityState:'visible'},window:{setInterval:()=>1,clearInterval(){},addEventListener(){},removeEventListener(){}}}).default;
function all(n){return !n||typeof n!=='object'?[]:Array.isArray(n)?n.flatMap(all):[n,...all(n.props?.children)];}
const text=n=>all(n).map(x=>typeof x==='string'?x:'').join('')+(typeof n?.props?.children==='string'?n.props.children:'');
(async()=>{for(let i=0;i<6;i++){cursor=0;tree=Component();effects.splice(0).forEach(fn=>fn());await Promise.resolve();}
 assert.deepEqual(calls,['receipt_overdue_report_items']);
 const strong=all(tree).filter(n=>n.type==='strong').map(n=>n.props.children);assert.deepEqual(strong,['受取評価の遅れ','受取評価の注意']);
 const links=all(tree).filter(n=>n.type==='a').map(n=>n.props.href);assert.deepEqual(links,['https://contact.auctions.yahoo.co.jp/buyer/top?aid=w1234567890','https://paypayfleamarket.yahoo.co.jp/transaction/z123']);
 const small=all(tree).filter(n=>n.type==='small').map(n=>[].concat(n.props.children).join(''));assert(small[0].includes('サイトで確認')&&small[0].includes('12/04の報告'),small[0]);
 console.log('PASS: overdue receipt report rows, order, transaction links and reasons');})().catch(e=>{console.error(e);process.exitCode=1;});
