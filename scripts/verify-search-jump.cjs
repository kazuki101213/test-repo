// 2026-12-06 ユーザー指示：検索は一覧を絞り込まず、当たった行が一番上に来るまでスクロールする（在庫・予備・商品リスト）。
const fs=require('fs'),vm=require('vm'),ts=require('typescript'),assert=require('assert/strict');
const compile=file=>ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;

let cursor=0;const hooks=[];let effects=[];
const react={
  useState(v){const i=cursor++;hooks[i]??={value:v};return[hooks[i].value,n=>{hooks[i].value=typeof n==='function'?n(hooks[i].value):n;}];},
  useRef(v){return hooks[cursor++]??={current:v};},
  useEffect(fn,deps){const i=cursor++;const h=hooks[i];if(!deps||!h||deps.some((d,j)=>d!==h.deps[j])){hooks[i]={deps};effects.push(fn);}},
};
const frames=[];const scrolled=[];const elements=new Map();
const ctx={exports:{},require:id=>id==='react'?react:id==='react/jsx-runtime'?{jsx:(t,p)=>({t,p}),jsxs:(t,p)=>({t,p})}:{},
  requestAnimationFrame:fn=>{frames.push(fn);return frames.length;},cancelAnimationFrame(){},
  CSS:{escape:v=>v},getComputedStyle:element=>({scrollMarginTop:'8px',overflowY:element.box?'auto':'visible'}),
  document:{querySelectorAll:selector=>{const id=/="(.*)"\]$/.exec(selector)[1];return elements.has(id)?[elements.get(id)]:[];}}};
vm.runInNewContext(compile('apps/admin/src/hooks/useSearchJump.tsx'),ctx);
const {useSearchJump}=ctx.exports;
const element=id=>({parentElement:null,getClientRects:()=>[1],scrollIntoView:opts=>scrolled.push([id,opts.block])});
function render(ids,hits,key){cursor=0;effects=[];const view=useSearchJump(ids,hits,key);effects.forEach(fn=>fn());frames.splice(0).forEach(fn=>fn());return view;}

const ids=['a','b','c','d','e'];
// 当たりは一覧の並び順で数える。絞り込まないので並び（ids）はそのまま。
let view=render(ids,new Set(['d','b']),'k1');
assert.deepEqual([...view.hits],['b','d']);assert.equal(view.currentId,'b');assert.equal(view.currentPosition,1);
assert.equal(view.hitClass('b'),' search-hit search-current');assert.equal(view.hitClass('d'),' search-hit');assert.equal(view.hitClass('a'),'');
// まだ行が描かれていなければスクロールせず、描かれた次の描画で一番上へ動かす。
assert.deepEqual(scrolled,[]);
elements.set('b',element('b'));elements.set('d',element('d'));
view=render(ids,new Set(['d','b']),'k1');
assert.deepEqual(scrolled,[['b','start']]);
// 定期的な読み直し（同じ検索）では、もう一度動かさない。
view=render(ids,new Set(['d','b']),'k1');
assert.equal(scrolled.length,1);
// ▼で次の当たり、最後の次は最初へ戻る。
view.next();view=render(ids,new Set(['d','b']),'k1');
assert.equal(view.currentId,'d');assert.deepEqual(scrolled.at(-1),['d','start']);
view.next();view=render(ids,new Set(['d','b']),'k1');
assert.equal(view.currentId,'b');
view.prev();view=render(ids,new Set(['d','b']),'k1');
assert.equal(view.currentId,'d');
// 検索の文字を変えたら最初の当たりから。
view=render(ids,new Set(['e','d']),'k2');view=render(ids,new Set(['e','d']),'k2');
assert.equal(view.currentId,'d');assert.deepEqual(scrolled.at(-1),['d','start']);
// 検索なし・当たりなしは何もしない。
view=render(ids,null,'');assert.equal(view.currentId,null);assert.equal(view.currentPosition,-1);assert.equal(view.hitClass('a'),'');
view=render(ids,new Set(),'k3');assert.equal(view.index,-1);

// 3画面とも、検索の文字で一覧を絞り込まず、当たりへスクロールする作りになっていること。
// 表の枠の中だけを動かす（ページ全体は動かさない）。当たりの行の上端を枠の上端（＋余白8px）へ。
{const box={box:true,scrollTop:100,scrollHeight:1000,clientHeight:300,parentElement:null,getBoundingClientRect:()=>({top:50})};
 const row={parentElement:{parentElement:box},getClientRects:()=>[1],getBoundingClientRect:()=>({top:250}),scrollIntoView(){throw new Error('page must not scroll');}};
 ctx.document.documentElement={style:{getPropertyValue:()=>''}};
 ctx.getComputedStyle=element=>({scrollMarginTop:'8px',overflowY:element===box?'auto':'visible'});
 elements.clear();elements.set('x',row);render(['x'],new Set(['x']),'box');
 assert.equal(box.scrollTop,100+200-8);}
// 色を付ける行（markIds）は、移る先（hits）と別に渡せる（在庫：付属品にも色、移るのはグループごと）。
{elements.clear();cursor=0;effects=[];hooks.length=0;
 const v=useSearchJump(['p'],new Set(['p']),'mark','data-item-id',new Set(['p','acc']));
 assert.equal(v.hitClass('acc'),' search-hit');assert.equal(v.hitClass('p'),' search-hit search-current');assert.equal(v.hitClass('x'),'');assert.equal(v.settled,false);}
// 在庫は窓（当たりの前後）で読む。詳しくは verify-inventory-search-window.cjs。
const spares=fs.readFileSync('apps/admin/src/pages/Spares.tsx','utf8');
assert.match(spares,/queryField !== 'owner' \|\| matchesSpareSearch/);
assert.match(spares,/data-search-id=\{row\.id\}/);
const products=fs.readFileSync('apps/admin/src/pages/Products.tsx','utf8');
assert.match(products,/fetchProducts\(undefined, ownerFilter \|\| undefined\)/);
assert.match(products,/fetchProducts\(searchText, ownerFilter \|\| undefined\)/);
assert.match(products,/data-search-id=\{p\.id\}/);
console.log('PASS search jump: list order, highlight, scroll once per hit, next/prev wrap, reset on new search; spares/products keep all rows');
