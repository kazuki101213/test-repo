// Receipt files are kept on the device across reloads so the same file is not downloaded again.
const fs=require('fs'),vm=require('vm'),ts=require('typescript'),assert=require('assert/strict');
const compile=file=>ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
function fakeCaches(){
 const stores=new Map();
 const open=async name=>{if(!stores.has(name))stores.set(name,new Map());const map=stores.get(name);return{
  match:async key=>{const hit=map.get(String(key.url??key));return hit?hit.clone():undefined;},
  put:async(key,response)=>{map.set(String(key.url??key),response.clone());},
  delete:async key=>map.delete(String(key.url??key)),
  keys:async()=>[...map.keys()].map(url=>new Request(url)),
 };};
 return{stores,api:{open,delete:async name=>stores.delete(name)}};
}
const load=(extra)=>{const ctx={exports:{},Response,Request,Blob,Date:extra.Date,caches:extra.caches,JSON,Map,Number,String,encodeURIComponent};vm.runInNewContext(compile('packages/shared/src/receiptBlobCache.ts'),ctx);return ctx.exports;};
(async()=>{
 let now=1_000_000;const clock={now:()=>now};
 const device=fakeCaches();let downloads=0;
 const download=async()=>{downloads++;return new Blob(['receipt bytes'],{type:'image/jpeg'});};
 let api=load({Date:clock,caches:device.api});
 assert.equal(await (await api.cachedReceiptBlob('one','staff/2026-12/a.jpg',download)).text(),'receipt bytes');
 assert.equal(downloads,1);
 // A page reload starts with an empty memory cache but finds the kept copy.
 api=load({Date:clock,caches:device.api});now+=600000;
 const again=await api.cachedReceiptBlob('one','staff/2026-12/a.jpg',download);
 assert.equal(downloads,1,'Reload reuses the copy kept on the device');assert.equal(again.type,'image/jpeg');assert.equal(await again.text(),'receipt bytes');
 // Another user on the same device never gets this copy, and their save drops the first user's copies.
 api=load({Date:clock,caches:device.api});await api.cachedReceiptBlob('two','staff/2026-12/a.jpg',download);assert.equal(downloads,2,'Copies are per user');
 api=load({Date:clock,caches:device.api});await api.cachedReceiptBlob('one','staff/2026-12/a.jpg',download);assert.equal(downloads,3,'Switching users removes the other user copies');
 // Expired copies are downloaded again.
 api=load({Date:clock,caches:device.api});now+=api.RECEIPT_DEVICE_CACHE_MS+1;await api.cachedReceiptBlob('one','staff/2026-12/a.jpg',download);assert.equal(downloads,4,'Kept copies expire');
 // Sign-out removes everything kept.
 await api.clearReceiptFileCache();assert.equal(device.stores.size,0,'Sign-out removes kept receipt files');
 api=load({Date:clock,caches:device.api});await api.cachedReceiptBlob('one','staff/2026-12/a.jpg',download);assert.equal(downloads,5);
 // A failed download is not kept, and a later open retries.
 api=load({Date:clock,caches:device.api});
 await assert.rejects(api.cachedReceiptBlob('one','staff/2026-12/bad.jpg',async()=>{throw Error('download failed');}),/failed/);
 await api.cachedReceiptBlob('one','staff/2026-12/bad.jpg',download);assert.equal(downloads,6,'Failed download can retry');
 // Without Cache Storage (old browser or blocked), it still works from memory only.
 api=load({Date:clock,caches:undefined});await api.cachedReceiptBlob('one','x.jpg',download);await api.cachedReceiptBlob('one','x.jpg',download);assert.equal(downloads,7);
 // A broken device cache never breaks display.
 api=load({Date:clock,caches:{open:async()=>{throw Error('blocked');},delete:async()=>{throw Error('blocked');}}});
 assert.equal(await (await api.cachedReceiptBlob('one','y.jpg',download)).text(),'receipt bytes');await api.clearReceiptFileCache();
 // Total size is bounded (100MB): the oldest copies are dropped first.
 {const big=fakeCaches();let t=5_000_000;const c={now:()=>t};const a=load({Date:c,caches:big.api});
  const file=n=>async()=>new Blob([new Uint8Array(15*1024*1024).fill(n)],{type:'application/pdf'});
  for(let n=0;n<8;n++){t+=1000;await a.cachedReceiptBlob('one','big'+n+'.pdf',file(n));}
  const kept=[...big.stores.get('bussan-receipt-files-v1').keys()];
  assert.equal(kept.length,6,'15MB x 8 files keep only the newest 6 (90MB) under the 100MB limit');
  assert(!kept.some(url=>url.endsWith('big0.pdf')||url.endsWith('big1.pdf')),'Oldest copies are dropped first');
  const oversized=fakeCaches();const o=load({Date:c,caches:oversized.api});
  await o.cachedReceiptBlob('one','huge.pdf',async()=>new Blob([new Uint8Array(21*1024*1024)]));
  assert.equal(oversized.stores.get('bussan-receipt-files-v1')?.size??0,0,'Files over 20MB are not kept on the device');}
 // A sign-out that starts while a download is being saved leaves nothing behind,
 // and never removes what the next person saves after it.
 {const race=fakeCaches();let release;const gate=new Promise(r=>release=r);const t={now:()=>9_000_000};
  const a=load({Date:t,caches:race.api});
  const slow=a.cachedReceiptBlob('one','slow.pdf',async()=>{await gate;return new Blob(['first person']);});
  await new Promise(r=>setTimeout(r,0));
  const cleared=a.clearReceiptFileCache();release();await slow;await cleared;
  const left=race.stores.get('bussan-receipt-files-v1');assert.equal(left?.size??0,0,'Sign-out during a save leaves no copy');
  let next=0;await a.cachedReceiptBlob('two','next.pdf',async()=>{next++;return new Blob(['next person']);});
  assert.equal(race.stores.get('bussan-receipt-files-v1').size,1,'The next person keeps their copy');
  const b=load({Date:t,caches:race.api});await b.cachedReceiptBlob('two','next.pdf',async()=>{next++;return new Blob(['x']);});assert.equal(next,1);}
 // Sign-out paths clear the kept files.
 const supabase=fs.readFileSync('packages/shared/src/supabase.ts','utf8');
 assert.match(supabase,/clearDeviceCache\(\);await clearReceiptFileCache\(\);/);assert.match(supabase,/SIGNED_OUT'\)\{clearPhotoUrlCache\(\);void clearReceiptFileCache\(\);\}/);
 console.log('PASS: receipt files kept per user across reloads, expiry, sign-out clearing, failure retry and fallback without Cache Storage');
})().catch(error=>{console.error(error);process.exitCode=1;});
