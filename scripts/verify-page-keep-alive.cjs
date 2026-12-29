// 2026-12-02：タブの画面を3分間残す決まりを確かめる（管理・納品アプリ共通）。
const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),assert=require('node:assert/strict');
const compile=f=>ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const ctx={exports:{}};
vm.runInNewContext(compile('packages/shared/src/pageKeepAlive.ts'),ctx);
const {switchKeptPage,pruneKeptPages,keptPageKeys,PAGE_KEEP_ALIVE_MS}=ctx.exports;
const plain=v=>JSON.parse(JSON.stringify(v));
let kept={dashboard:null};
kept=switchKeptPage(kept,'dashboard','inventory',1000);
assert.deepEqual(plain(kept),{dashboard:1000,inventory:null},'離れた画面に時刻、開いた画面はnull');
assert.deepEqual(plain(keptPageKeys(kept,'inventory',['dashboard','inventory','ledger'])),['dashboard','inventory'],'残っている画面と今の画面だけ、並びは固定');
kept=switchKeptPage(kept,'inventory','dashboard',2000);
assert.deepEqual(plain(kept),{dashboard:null,inventory:2000},'戻った画面はnullに戻る');
assert.equal(pruneKeptPages(kept,2000+PAGE_KEEP_ALIVE_MS-1),kept,'3分未満なら残す（同じものを返す）');
assert.deepEqual(plain(pruneKeptPages(kept,2000+PAGE_KEEP_ALIVE_MS)),{dashboard:null},'3分過ぎた画面は外す。今の画面は外さない');
kept=switchKeptPage({dashboard:null,inventory:1},'dashboard','ledger',1+PAGE_KEEP_ALIVE_MS);
assert.deepEqual(plain(kept),{dashboard:1+PAGE_KEEP_ALIVE_MS,ledger:null},'切り替えのときにも古い画面を外す');
assert.deepEqual(plain(keptPageKeys({a:null},'b',['a','b','c'])),['a','b'],'初めて開く画面も描く');
assert.deepEqual(plain(pruneKeptPages({a:null,b:5,c:6},Number.POSITIVE_INFINITY)),{a:null},'アプリを裏に回したら今の画面だけ残す');
for(const app of ['admin','delivery']){const src=fs.readFileSync(`apps/${app}/src/components/KeptPages.tsx`,'utf8');assert.match(src,/visibilityState === 'hidden'\) setKept\(current => pruneKeptPages\(current, Number\.POSITIVE_INFINITY\)\)/);assert.match(src,/delete scroll\.current\[key\]/);assert.match(src,/if \(shown\.current !== active\) scroll\.current\[shown\.current\] = window\.scrollY;/);}
assert.match(fs.readFileSync('apps/admin/src/responsive.css','utf8'),/\.layout main > \.kept-page > \*/,'入れ物の中の画面にも幅の決まりを当てる');
// 両アプリがこの仕組みでタブを描き、請求書とFBA納品（納品アプリ）は残さないこと。
const admin=fs.readFileSync('apps/admin/src/App.tsx','utf8'),delivery=fs.readFileSync('apps/delivery/src/App.tsx','utf8');
assert.match(admin,/<KeptPages active=\{visiblePage\}/);
assert.match(delivery,/<KeptPages active=\{tab\} keep=\{\['tasks', 'spares', 'bid-calculator', 'bid-days-off', 'notifications'\]\}/);
for(const app of ['admin','delivery'])assert.match(fs.readFileSync(`apps/${app}/src/styles.css`,'utf8'),/\.kept-page\[hidden\] \{ display: none; \}/);
console.log('verify-page-keep-alive: ok');
