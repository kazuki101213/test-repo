// 同じ読み込みの連発だけを遅らせ、普段の読み込み・書き込み・認証は遅らせないことを確かめる。
const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),assert=require('node:assert/strict');
const compile=f=>ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const warnings=[];
const ctx={exports:{},Math,URL,DOMException,Request,Response,setTimeout,clearTimeout,console:{warn:(...a)=>warnings.push(a.join(' '))}};
vm.runInNewContext(compile('packages/shared/src/requestGuard.ts'),ctx);
const {isNetworkFailure,guardedReadKey,readGuardDelay,resetReadGuard,createGuardedFetch,READ_GUARD_LIMIT,READ_GUARD_PAUSE_MS,READ_GUARD_WINDOW_MS}=ctx.exports;
const base='https://x.supabase.co';

// 対象：GET/HEADと read_/list_ のRPC。書き込み・認証・ストレージは対象外。
assert.ok(guardedReadKey(`${base}/rest/v1/v_delivery_tasks?id=eq.1`,{method:'GET'}));
assert.ok(guardedReadKey(`${base}/rest/v1/photo_reviews?item_id=eq.1`));
assert.ok(guardedReadKey(`${base}/rest/v1/rpc/read_inventory_page`,{method:'POST',body:'{}'}));
assert.equal(guardedReadKey(`${base}/rest/v1/rpc/save_delivery_description`,{method:'POST',body:'{}'}),null);
assert.equal(guardedReadKey(`${base}/rest/v1/items?id=eq.1`,{method:'PATCH'}),null);
assert.equal(guardedReadKey(`${base}/auth/v1/user`),null);
assert.equal(guardedReadKey(`${base}/storage/v1/object/sign/item-photos`,{method:'POST'}),null);
assert.notEqual(guardedReadKey(`${base}/rest/v1/rpc/read_inventory_page`,{method:'POST',body:'{"a":1}'}),guardedReadKey(`${base}/rest/v1/rpc/read_inventory_page`,{method:'POST',body:'{"a":2}'}));

// 1分に上限回までは待たない。超えた分だけ待つ。違う読み込みは別に数える。
resetReadGuard();
let now=1_000_000;
for(let i=0;i<READ_GUARD_LIMIT;i++)assert.equal(readGuardDelay('k',now+i*100),0,'普段の回数では待たない');
assert.equal(readGuardDelay('k',now+READ_GUARD_LIMIT*100),READ_GUARD_PAUSE_MS,'上限を超えたら間を空ける');
assert.equal(readGuardDelay('other',now+READ_GUARD_LIMIT*100),0,'別の読み込みは影響を受けない');
assert.equal(readGuardDelay('k',now+READ_GUARD_LIMIT*100+READ_GUARD_PAUSE_MS),READ_GUARD_PAUSE_MS,'連発が続く間は間を空け続ける');
assert.equal(readGuardDelay('k',now+READ_GUARD_WINDOW_MS*3),0,'1分以上止めば元に戻る');

// 5秒ごと（一覧の自動更新の最短）や15秒ごと（監視）では一度も待たない。
resetReadGuard();
for(let i=0;i<200;i++)assert.equal(readGuardDelay('list',i*5000),0);
for(let i=0;i<200;i++)assert.equal(readGuardDelay('watch',i*15000),0);

// 1秒ごとの連発（今回の不具合）は、上限後は10秒おきに抑えられる。
resetReadGuard();
let t=0,sent=0;
while(t<5*60_000){t+=1000+readGuardDelay('loop',t);sent++;}
assert.ok(sent<=READ_GUARD_LIMIT+30,`5分で${sent}回に抑えられる（対策前は300回）`);

(async()=>{
  resetReadGuard();
  let clock=0;const calls=[];
  const guarded=createGuardedFetch(async(input)=>{calls.push(String(input));return new Response('[]');},()=>clock);
  for(let i=0;i<READ_GUARD_LIMIT;i++)await guarded(`${base}/rest/v1/photo_reviews?item_id=eq.1`);
  assert.equal(calls.length,READ_GUARD_LIMIT);
  // 書き込みは何回でも待たない。
  for(let i=0;i<50;i++)await guarded(`${base}/rest/v1/rpc/save_delivery_description`,{method:'POST',body:'{}'});
  assert.equal(calls.length,READ_GUARD_LIMIT+50);
  // 上限を超えた読み込みは中止できる。
  const controller=new AbortController();
  const pending=guarded(`${base}/rest/v1/photo_reviews?item_id=eq.1`,{signal:controller.signal});
  controller.abort();
  await assert.rejects(pending);
  assert.equal(calls.length,READ_GUARD_LIMIT+50,'中止した読み込みは送らない');
  assert.equal(warnings.length,1,'警告は1回だけ');

  // 2026-12-02：通信が切れた読み込みは少し待って読み直す。書き込みは読み直さない。
  assert.ok(isNetworkFailure(new TypeError('Load failed')));
  assert.ok(isNetworkFailure(new TypeError('Failed to fetch')));
  assert.ok(!isNetworkFailure(new DOMException('Aborted','AbortError')));
  assert.ok(!isNetworkFailure(new Error('boom')));
  resetReadGuard();
  let fails=0;const seen=[];
  const flaky=createGuardedFetch(async(input,init)=>{seen.push(init?.method??'GET');if(fails-->0)throw new TypeError('Load failed');return new Response('[]');},()=>0,[1,1]);
  fails=1;assert.equal((await flaky(`${base}/rest/v1/rpc/read_dashboard_purchaser_summary`,{method:'POST',body:'{}'})).status,200,'1回切れても読み直して成功');
  assert.equal(seen.length,2);
  fails=2;seen.length=0;assert.equal((await flaky(`${base}/rest/v1/v_stock_summary?select=*`)).status,200,'2回切れても成功');
  assert.equal(seen.length,3);
  fails=5;seen.length=0;await assert.rejects(flaky(`${base}/rest/v1/v_stock_summary?select=*`),/Load failed/,'3回目も切れたらエラーを返す');
  assert.equal(seen.length,3,'読み直しは2回まで');
  fails=1;seen.length=0;await assert.rejects(flaky(`${base}/rest/v1/rpc/save_delivery_description`,{method:'POST',body:'{}'}),/Load failed/,'書き込みは読み直さない');
  assert.equal(seen.length,1);
  fails=1;seen.length=0;await assert.rejects(flaky(`${base}/auth/v1/user`),/Load failed/,'認証は読み直さない');
  assert.equal(seen.length,1);
  // 中止された読み込みは読み直さない。
  const ac=new AbortController();fails=1;seen.length=0;
  const aborting=createGuardedFetch(async()=>{ac.abort();throw new TypeError('Load failed');},()=>0,[1,1]);
  await assert.rejects(aborting(`${base}/rest/v1/v_stock_summary`,{signal:ac.signal}));
  // 中継の混雑（504・544）は読み直す。500（DBのエラー）はそのまま返す。
  let statuses=[544,200];seen.length=0;
  const gw=createGuardedFetch(async()=>{seen.push(1);return new Response('{}',{status:statuses.shift()});},()=>0,[1,1]);
  assert.equal((await gw(`${base}/rest/v1/v_stock_summary`)).status,200);
  statuses=[500,200];assert.equal((await gw(`${base}/rest/v1/v_stock_summary`)).status,500,'500は読み直さない');
  statuses=[504,504,504];assert.equal((await gw(`${base}/rest/v1/v_stock_summary`)).status,504,'読み直しても駄目なら最後の応答を返す');
  // 読み直す前に、使わない応答の本文を捨てる。
  let cancelled=0;const bodies=[502,200];
  const gw2=createGuardedFetch(async()=>{const st=bodies.shift();const r=new Response(new ReadableStream({start(){},cancel(){cancelled++;}}),{status:st});return r;},()=>0,[1,1]);
  assert.equal((await gw2(`${base}/rest/v1/v_stock_summary`)).status,200);
  assert.equal(cancelled,1,'502の本文は捨てる');
  console.log('verify-request-guard: ok');
})().catch(error=>{console.error(error);process.exit(1);});
