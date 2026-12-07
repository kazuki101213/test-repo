const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),assert=require('node:assert/strict');
const errorMessageModule=()=>{const m={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync('apps/admin/src/errorMessage.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:m.exports,Error,String});return m.exports;};
const compile=file=>ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const estimates={exports:{}};
vm.runInNewContext(compile('apps/admin/src/productEstimates.ts'),estimates);
const jsx=(type,props)=>({type,props});
const all=n=>!n||typeof n!=='object'?[]:Array.isArray(n)?n.flatMap(all):[n,...all(n.props?.children)];
const text=n=>n==null?'':Array.isArray(n)?n.map(text).join(''):typeof n==='object'?text(n.props?.children):String(n);
let hooks=[],cursor=0,effects=[],dirty=true,tree,request=null,release,fail=true,calls=[];
let rows=[1,2,3].map(n=>({id:'p'+n,asin:'B00000000'+n,model_no:'MODEL'+n,amazon_url:'https://www.amazon.co.jp/dp/B00000000'+n}));
const react={useState(initial){const i=cursor++;hooks[i]??={value:typeof initial==='function'?initial():initial};return[hooks[i].value,v=>{hooks[i].value=typeof v==='function'?v(hooks[i].value):v;dirty=true;}];},useRef(v){return hooks[cursor++]??={current:v};},useEffect(fn,deps){const i=cursor++;if(!hooks[i]||deps.some((v,j)=>v!==hooks[i].deps[j])){hooks[i]?.cleanup?.();const h=hooks[i]={deps};effects.push(()=>h.cleanup=fn());}}};
const confirmation={useTaskConfirmation:()=>({pending:!!request,confirmation:null,ask(label,action,notice){request={label,action,notice};dirty=true;}})};
const me={id:'admin-a',name:'管理者'};
const muteCalls=[];const api={updateProductNotifyMuted:async(p,m)=>{muteCalls.push([p.id,m]);},fetchProductCatalogOwners:async()=>[me],fetchProducts:async query=>rows.filter(row=>!query||row.model_no.includes(query)),fetchProductSaleSummaries:async()=>[],deleteProducts:async ids=>{calls.push([...ids]);await new Promise(r=>release=r);if(fail)throw Error('通信エラー');rows=rows.filter(row=>!ids.includes(row.id));return ids;}};
const ctx={exports:{},Error,require:id=>/(^|\/)useSearchJump$/.test(id)?{useSearchJump:()=>({hits:[],index:-1,currentId:null,currentPosition:-1,hitClass:()=>'',next(){},prev(){}}),SearchJumpNav:()=>null}:id==='react'?react:id==='react/jsx-runtime'?{jsx,jsxs:jsx}:id==='../api'?api:id==='../components/TaskConfirmation'?confirmation:id==='../productEstimates'?estimates.exports:id==='../errorMessage'?errorMessageModule():id==='../mercariSearch'?{mercariSearchUrl:m=>'https://jp.mercari.com/search?keyword='+encodeURIComponent(m)}:id==='@bussan/shared'?{yen:n=>String(n??'—'),staffDisplayName:staff=>staff.name}:{default:'stub'},setTimeout:fn=>{fn();return 1;},clearTimeout(){}};
vm.runInNewContext(compile('apps/admin/src/pages/Products.tsx'),ctx);
async function settle(){for(let i=0;i<30;i++){if(dirty){cursor=0;dirty=false;tree=ctx.exports.default({me});effects.splice(0).forEach(fn=>fn());}await Promise.resolve();}}
const checks=()=>all(tree).filter(n=>n.type==='input'&&n.props.type==='checkbox'&&String(n.props['aria-label']).endsWith('を選択'));
const mutes=()=>all(tree).filter(n=>n.type==='input'&&n.props.type==='checkbox'&&String(n.props['aria-label']).endsWith('を通知しない'));
const remove=()=>all(tree).find(n=>n.type==='button'&&text(n)==='削除');
(async()=>{
 await settle();assert(remove().props.disabled);assert.equal(checks().length,3);
 const toolbar=all(tree).find(n=>n.props?.className==='toolbar product-search-toolbar');assert.equal(all(toolbar).filter(n=>n.type==='button').map(text).join(','),'CSV,削除');
  const headers=all(tree).filter(n=>n.type==='thead')[0];const labels=all(headers).filter(n=>n.type==='th');assert.equal(labels.at(-5).props.children,'実績');assert.equal(labels.at(-4).props.children,'サイズ');assert.equal(labels.at(-3).props.children,'メモ');assert.equal(labels.at(-2).props.children,'通知しない');assert.equal(labels.at(-1).props['aria-label'],'選択');
  // 2026-12-04 通知しない：サイズの右のチェック。押すと保存し、表示も付く。選択のチェックとは別。
  assert.equal(mutes().length,3);assert(mutes().every(n=>!n.props.checked));await mutes()[2].props.onChange({target:{checked:true}});await settle();assert.deepEqual(muteCalls,[['p3',true]]);assert(mutes()[2].props.checked);assert.equal(checks().filter(n=>n.props.checked).length,0);
 checks()[0].props.onChange({target:{checked:true}});checks()[1].props.onChange({target:{checked:true}});await settle();assert(!remove().props.disabled);
 remove().props.onClick();await settle();assert.equal(calls.length,0);assert(request.label.includes('2件'));assert(request.label.includes('MODEL1'));assert(request.label.includes('MODEL2'));assert(!request.label.includes('MODEL3'));
 request=null;dirty=true;await settle();assert.equal(calls.length,0,'Cancel has no writes');
 remove().props.onClick();await settle();const pending=request.action();await request.action();assert.equal(calls.length,1,'Double submit is locked');release();await assert.rejects(pending,/通信エラー/);await settle();assert.equal(checks().filter(n=>n.props.checked).length,2);
 fail=false;const retry=request.action();release();await retry;request=null;dirty=true;await settle();assert.equal(calls.length,2);assert.equal(calls[1].join(','),'p1,p2');assert.equal(checks().length,1);assert(remove().props.disabled);assert(text(tree).includes('1 件'));
 checks()[0].props.onChange({target:{checked:true}});await settle();all(tree).find(n=>n.props?.['aria-label']==='商品リストを検索').props.onChange({target:{value:'MODEL'}});await settle();assert.equal(checks().filter(n=>n.props.checked).length,0);assert(remove().props.disabled);
 // 2026-11-30 削除は本当に消す：DBの関数に渡し、消せた商品だけを返す（在庫とつながっている商品は残る）。
 const calls2=[];let result={data:[{id:'p1',deleted:true,reason:null},{id:'p2',deleted:false,reason:'在庫とつながっているため削除できません'}],error:null};
 const mod={exports:{},Error,require:id=>/(^|\/)useSearchJump$/.test(id)?{useSearchJump:()=>({hits:[],index:-1,currentId:null,currentPosition:-1,hitClass:()=>'',next(){},prev(){}}),SearchJumpNav:()=>null}:id==='@bussan/shared'?{getSupabase:()=>({rpc:async(name,args)=>{calls2.push([name,args.p_ids.join(',')]);return result;}})}:{}};
 vm.runInNewContext(compile('apps/admin/src/api.ts'),mod);
 assert.equal((await mod.exports.deleteProducts([])).length,0);assert.equal(calls2.length,0);
 assert.equal((await mod.exports.deleteProducts(['p1','p2','p1'])).join(','),'p1','Only deleted rows are returned');assert.deepEqual(calls2,[['delete_catalog_products','p1,p2']]);
 result={data:null,error:Error('permission denied')};await assert.rejects(mod.exports.deleteProducts(['p1']),/permission denied/);
 await assert.rejects(mod.exports.deleteProducts(Array.from({length:1001},(_,i)=>String(i))),/1000/);
 console.log('Product bulk selection placement, confirmation/cancel, failure retry, double-submit lock, search reset, count refresh and hard-delete API that keeps inventory-linked products passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
