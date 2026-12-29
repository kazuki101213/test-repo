// 使っている間だけ読み直す（30分操作なし・裏のタブでは読まない・戻ったら1回だけ読む）ことを確かめる。
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript'),assert=require('node:assert/strict');
const js=ts.transpileModule(fs.readFileSync('packages/shared/src/pollWhileInUse.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
let now=0,id=0;const timers=new Map(),events={};
const on=(name,fn)=>(events[name]??=[]).push(fn),fire=name=>(events[name]??[]).forEach(fn=>fn());
const window={setInterval:fn=>{timers.set(++id,fn);return id;},clearInterval:i=>timers.delete(i),addEventListener:on};
const document={visibilityState:'visible',addEventListener:on};
const ctx={exports:{},window,document,Date:{now:()=>now},Set};
vm.runInNewContext(js,ctx);
const {pollWhileInUse,POLL_IDLE_MS}=ctx.exports,step=ms=>{now+=ms;[...timers.values()].forEach(fn=>fn());};
assert.equal(POLL_IDLE_MS,30*60_000);
let reads=0;const stop=pollWhileInUse(()=>reads++,300000);
assert.equal(reads,0,'最初の1回は呼ぶ側が読む');
for(let i=0;i<5;i++)step(300000);
assert.equal(reads,5,'使っている間は今までどおり読む');
step(300000);assert.equal(reads,5,'30分操作がなければ読まない');
for(let i=0;i<100;i++)step(300000);
assert.equal(reads,5,'ずっと放っておいても読まない');
fire('pointermove');assert.equal(reads,6,'戻ったら1回だけすぐ読む');
fire('pointermove');fire('keydown');assert.equal(reads,6,'続けて動かしても読み直しは1回');
step(300000);assert.equal(reads,7,'その後は元の間隔に戻る');
document.visibilityState='hidden';step(300000);fire('pointermove');assert.equal(reads,7,'裏のタブでは読まない');
document.visibilityState='visible';fire('visibilitychange');assert.equal(reads,8,'表に出したら1回読む');
now+=POLL_IDLE_MS;step(0);document.visibilityState='hidden';fire('visibilitychange');document.visibilityState='visible';fire('visibilitychange');
assert.equal(reads,8,'操作がないまま表に出ただけでは読まない');
stop();fire('pointerdown');assert.equal(reads,8,'閉じた画面の分は読まない');assert.equal(timers.size,0);

// 管理アプリに、使っていない間も読み続ける書き方が残っていないこと。
const walk=dir=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(dir,e.name)):[path.join(dir,e.name)]);
// 読み込みをしないもの（画面の片付け・日付の表示）と、同期の進行中だけ動くもの。
const allowed=['components/KeptPages.tsx','components/DailySalesChart.tsx','hooks/usePurchaseSync.ts'].map(f=>path.join('apps/admin/src',f));
const left=walk('apps/admin/src').filter(f=>/\.tsx?$/.test(f)&&!allowed.includes(f)&&/setInterval\(/.test(fs.readFileSync(f,'utf8')));
assert.deepEqual(left,[],'定期の読み直しは pollWhileInUse を使う');
console.log('poll while in use ok');
