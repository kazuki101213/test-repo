// 2026-12-06 ユーザー指示：在庫の検索も絞り込まずに当たりへ動かす。全部を読むと時間切れになるので、当たりの前後だけ（窓）を読む仕組みの確認。
const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),assert=require('node:assert/strict');
const compile=f=>ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
let calls=[],response,queue=[];const sb={rpc:(name,args)=>{const call={name,args};calls.push(call);return {abortSignal(signal){call.signal=signal;return this;},then(resolve){return Promise.resolve(queue.length?queue.shift():response).then(resolve);}};}};
const device={exports:{},Date,JSON,globalThis:{}};vm.runInNewContext(compile('packages/shared/src/deviceCache.ts'),device);
const sync={exports:{},require:name=>name==='./staffNames'?{staffDisplayName:x=>x||''}:name==='./deviceCache'?device.exports:{getSupabase:()=>sb},Date,Map,Error};vm.runInNewContext(compile('packages/shared/src/inventorySync.ts'),sync);
const {mergeInventoryPage,cachedInventoryPage,rememberInventoryPage,fetchInventoryPage}=sync.exports;
let cursor=0,slots=[],effects=[],dirty=true,cleanups=[],clock=10000;const timers=new Map(),intervals=new Map(),listeners={};let timerId=0;
const react={useState(initial){const i=cursor++;if(!slots[i])slots[i]={value:typeof initial==='function'?initial():initial};return[slots[i].value,next=>{slots[i].value=typeof next==='function'?next(slots[i].value):next;dirty=true;}];},useRef(value){return slots[cursor++]??={current:value};},useCallback(fn,deps){const i=cursor++;if(!slots[i]||deps.some((v,n)=>v!==slots[i].deps[n]))slots[i]={fn,deps};return slots[i].fn;},useEffect(fn,deps){const i=cursor++,old=slots[i];if(!old||deps.some((v,n)=>v!==old.deps[n])){old?.cleanup?.();slots[i]={deps};effects.push(()=>slots[i].cleanup=fn());}}};
const document={visibilityState:'visible',addEventListener:(n,fn)=>listeners[n]=fn,removeEventListener:n=>delete listeners[n]};
const window={addEventListener:(n,fn)=>listeners[n]=fn,removeEventListener:n=>delete listeners[n]};
const hook={exports:{},require:name=>name==='react'?react:{...sync.exports,...require('./poll-while-in-use-module.cjs')(()=>hook)},Date:{now:()=>Date.now()+clock},AbortController,JSON,globalThis:{window},document,
setTimeout:(fn)=>{timers.set(++timerId,fn);return timerId;},clearTimeout:id=>timers.delete(id),setInterval:(fn,ms)=>{assert.equal(ms,300000,'Inventory uses five-minute background refresh');intervals.set(++timerId,fn);return timerId;},clearInterval:id=>intervals.delete(id)};
vm.runInNewContext(compile('apps/admin/src/hooks/useInventoryPage.ts'),hook);
let owner='hook-user';const plain=x=>JSON.parse(JSON.stringify(x));
let filters={queryField:'model',query:'DMR',jump:true},view;
async function settle(){for(let i=0;i<25;i++){if(dirty){dirty=false;cursor=0;view=hook.exports.useInventoryPage('management',owner,filters);effects.splice(0).forEach(fn=>fn());}await Promise.resolve();}}
async function flush(){await settle();for(const [id,fn]of [...timers]){timers.delete(id);fn();}await settle();}
const page=(offset,count,hits,total=2869)=>({data:{ids:Array.from({length:count},(_,i)=>'g'+(offset+i)),rows:Array.from({length:count},(_,i)=>({id:'g'+(offset+i)})),fingerprints:{},total,offset,hits},error:null});
const hits=[{id:'g2000',rank:2000},{id:'g2000a',rank:2000},{id:'g2500',rank:2500}];
(async()=>{
 // 1回目は offset を渡さない（データベースが最初の当たりの10グループ前から読む）。jump は送る。
 response=page(1990,50,hits);await flush();
 let args=calls.at(-1).args;assert.equal(args.p_filters.jump,true);assert.equal('offset' in args.p_filters,false);assert.equal(args.p_limit,50);
 assert.equal(view.offset,1990);assert.equal(view.earlier,true);assert.equal(view.more,true);assert.deepEqual(plain(view.hits),plain(hits));assert.equal(view.rows[0].id,'g1990');
 // 窓の中の当たりへは読み直さない。
 let before=calls.length;view.jumpTo(2000);await flush();assert.equal(calls.length,before);
 // 遠い当たり（2500）へは窓ごと移す（たくさん読まない）。
 response=page(2490,50,hits);view.jumpTo(2500);await flush();args=calls.at(-1).args;assert.equal(args.p_filters.offset,2490);assert.equal(args.p_limit,50);assert.equal(view.offset,2490);
 // 近い当たりは窓を広げる（下へ）。
 response=page(2490,100,hits);view.jumpTo(2560);await flush();args=calls.at(-1).args;assert.equal(args.p_filters.offset,2490);assert.equal(args.p_limit,2560-2490+40);
 // 上へ前の商品を読み足す：先頭を50グループ前にして、その分だけ多く読む。
 const limitNow=args.p_limit;response=page(2440,limitNow+50,hits);view.loadEarlier();await flush();args=calls.at(-1).args;assert.equal(args.p_filters.offset,2440);assert.equal(args.p_limit,limitNow+50);assert.equal(view.offset,2440);
 // 下へ「さらに表示」：先頭はそのまま。
 response=page(2440,limitNow+100,hits);view.loadMore();await flush();args=calls.at(-1).args;assert.equal(args.p_filters.offset,2440);assert.equal(args.p_limit,limitNow+100);
 // 先頭（0）まで来たら、それ以上は読まない。
 filters={queryField:'model',query:'X',jump:true};dirty=true;response=page(0,50,[{id:'g3',rank:3}]);await flush();assert.equal(view.offset,0);assert.equal(view.earlier,false);
 before=calls.length;view.loadEarlier();await flush();assert.equal(calls.length,before);
 // 前の当たりが窓の少し上なら、上へ広げる。
 filters={queryField:'model',query:'Y',jump:true};dirty=true;response=page(1000,50,[{id:'g950',rank:950},{id:'g1010',rank:1010}]);await flush();
 response=page(970,80,[]);view.jumpTo(975);await flush();args=calls.at(-1).args;assert.equal(args.p_filters.offset,965);assert.equal(args.p_limit,85);
 // 少し離れた当たり（窓の先頭から40グループより上）は、窓を広げずに窓ごと移す（重くしない）。
 filters={queryField:'model',query:'Z',jump:true};dirty=true;response=page(1000,50,[]);await flush();
 response=page(940,50,[]);view.jumpTo(950);await flush();args=calls.at(-1).args;assert.equal(args.p_filters.offset,940);assert.equal(args.p_limit,50);
 // 検索していないとき（jump なし）は今までどおり：offset を送らず、窓の値も返さない。
 filters={queryField:'serial',query:''};dirty=true;response={data:{ids:['a'],rows:[{id:'a'}],fingerprints:{},total:2869},error:null};await flush();
 args=calls.at(-1).args;assert.equal('offset' in args.p_filters,false);assert.equal('jump' in args.p_filters,false);assert.equal(view.offset,0);assert.equal(view.earlier,false);assert.equal(view.hits,null);
 before=calls.length;view.jumpTo(500);view.loadEarlier();await flush();assert.equal(calls.length,before);
 // 項目フィルターで全部を読むとき（all）は、先頭から全部を読む。
 filters={queryField:'model',query:'DMR',jump:true};dirty=true;cursor=0;
 response=page(0,30,hits,30);for(let i=0;i<25;i++){if(dirty){dirty=false;cursor=0;view=hook.exports.useInventoryPage('management',owner,filters,true);effects.splice(0).forEach(fn=>fn());}await Promise.resolve();}
 for(const [id,fn]of [...timers]){timers.delete(id);fn();}for(let i=0;i<25;i++){if(dirty){dirty=false;cursor=0;view=hook.exports.useInventoryPage('management',owner,filters,true);effects.splice(0).forEach(fn=>fn());}await Promise.resolve();}
 args=calls.at(-1).args;assert.equal(args.p_filters.offset,0);assert.equal(args.p_limit,10000);assert.equal(view.earlier,false);
 // 在庫画面：検索中は jump を送り、本体・付属品どちらの当たりにも色を付け、上へ読み足す口がある。
 const screen=fs.readFileSync('apps/admin/src/pages/Inventory.tsx','utf8');
 assert.match(screen,/\.\.\.\(searching\?\{jump:true\}:\{\}\)/);
 assert.match(screen,/markSet:serverHits\?new Set\(serverHits\.map\(hit=>hit\.id\)\)/);
 assert.match(screen,/rowClass=\{searching\?jump\.hitClass:undefined\}/);
 assert.match(screen,/前の商品を表示/);
 assert.match(screen,/setTimeout\(\(\)=>inventory\.jumpTo\(jumpRank\),600\)/);
 const css=fs.readFileSync('apps/admin/src/styles.css','utf8');
 assert.match(css,/\.approved-inventory-row\.search-hit \{ background-color:#fff8db !important; \}/);
 const sql=fs.readFileSync('supabase/migrations/20261206120000_inventory_search_jump_window.sql','utf8');
 assert.match(sql,/coalesce\(\$1='management' and \$2->'jump'='true'::jsonb/);
 console.log('PASS inventory search window: auto offset, in-window no reload, far jump moves window, near jump widens, load earlier/more, top stop, non-search unchanged, all-rows mode');
})().catch(error=>{console.error(error);process.exit(1);});
