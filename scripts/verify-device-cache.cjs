// 2026-12-02：前回の数字を端末に残す仕組み（ダッシュボードをすぐ表示する）を確かめる。
const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),assert=require('node:assert/strict');
const compile=f=>ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const ctx={exports:{},Date,JSON};
vm.runInNewContext(compile('packages/shared/src/deviceCache.ts'),ctx);
const {readDeviceCache:read0,writeDeviceCache,clearDeviceCache,DEVICE_CACHE_MAX_AGE_MS,isPlainObject}=ctx.exports;
const any=()=>true;const readDeviceCache=(u,k,now,max,store)=>read0(u,k,any,now,max,store);
function memory(){const m=new Map();return{get length(){return m.size},key:i=>[...m.keys()][i]??null,getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k),m};}
const s=memory();
writeDeviceCache('u1','dashboard',{a:1},1000,s);
assert.deepEqual(JSON.parse(JSON.stringify(readDeviceCache('u1','dashboard',2000,DEVICE_CACHE_MAX_AGE_MS,s))),{a:1},'残した値を読める');
assert.equal(readDeviceCache('u2','dashboard',2000,DEVICE_CACHE_MAX_AGE_MS,s),null,'別の利用者には見せない');
assert.equal(readDeviceCache(null,'dashboard',2000,DEVICE_CACHE_MAX_AGE_MS,s),null,'ログインしていなければ使わない');
assert.equal(readDeviceCache('u1','dashboard',1000+DEVICE_CACHE_MAX_AGE_MS+1,DEVICE_CACHE_MAX_AGE_MS,s),null,'7日を超えたら使わない');
s.setItem('bussan-device-cache:v1:u1:broken','{壊れた');assert.equal(readDeviceCache('u1','broken',2000,DEVICE_CACHE_MAX_AGE_MS,s),null,'壊れていたら使わない');
s.setItem('other-app-key','keep');
clearDeviceCache(s);
assert.equal(s.getItem('other-app-key'),'keep','ほかの保存は消さない');
assert.equal([...s.m.keys()].filter(k=>k.startsWith('bussan-device-cache:')).length,0,'ログアウトで全部消す');
// 形が違う値は使わず、消す。
writeDeviceCache('u1','shape',{months:'配列ではない'},1000,s);
assert.equal(read0('u1','shape',v=>isPlainObject(v)&&Array.isArray(v.months),2000,DEVICE_CACHE_MAX_AGE_MS,s),null,'形が違えば使わない');
assert.equal(s.getItem('bussan-device-cache:v1:u1:shape'),null,'形が違う値は消す');
// 別の利用者が残した値は、次の利用者が読み書きした時点で消す。
writeDeviceCache('u1','dashboard',{a:1},1000,s);readDeviceCache('u2','dashboard',2000,DEVICE_CACHE_MAX_AGE_MS,s);
assert.equal(s.getItem('bussan-device-cache:v1:u1:dashboard'),null,'前の利用者の値は消える');
const full={...memory(),setItem(){throw new Error('QuotaExceeded')}};writeDeviceCache('u1','x',{a:1},1,full);
assert.equal(readDeviceCache('u1','x',1,DEVICE_CACHE_MAX_AGE_MS,null),null,'保存できない端末でも落ちない');
// 組み込み：ログアウトで消す。ダッシュボード・日別売上・Amazon振込が前回の値を最初に出し、読み直したら残す。
assert.match(fs.readFileSync('packages/shared/src/supabase.ts','utf8'),/invalidateReadCache\(\);clearPhotoUrlCache\(\);clearDeviceCache\(\);/);
const dash=fs.readFileSync('apps/admin/src/pages/Dashboard.tsx','utf8');
assert.match(dash,/readDeviceCache<DashboardCache>\(userId, cacheKey,/);assert.match(dash,/remember\(key, \{ stock: s, months: m, workload: w, mine: purchaser \}\)/);assert.match(dash,/dashboard:\$\{staff\.id\}:\$\{staff\.role\}:\$\{thisMonth\}/,'権限ごとに分ける');assert.match(dash,/前回の数字を表示中・更新しています/);assert.doesNotMatch(dash,/setPurchaseForecast\(null\)/,'読み直しの間も前の数字を消さない');
assert.match(fs.readFileSync('apps/admin/src/components/DailySalesChart.tsx','utf8'),/readDeviceCache<Snapshot>\(cacheUser, 'daily-sales-7d',/);
assert.match(fs.readFileSync('apps/admin/src/components/AmazonPayoutCard.tsx','utf8'),/readDeviceCache<AmazonPayoutSummary>\(cacheUser, 'amazon-payout',/);
console.log('verify-device-cache: ok');
