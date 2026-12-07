// Cache immutable receipt file bytes only; each reader owns and releases its own object URL.
// Receipt files never change at a path (each upload gets a new UUID path, upsert is off), so a
// copy kept on this device is reused across page reloads instead of downloading the file again.
// Which receipts are shown is always read fresh from the database, so a kept copy is only used
// for a row the user can still see.
const limit=32*1024*1024;
const cache=new Map<string,{blob:Blob;at:number}>();
const pending=new Map<string,Promise<Blob>>();
let bytes=0;

const deviceCacheName='bussan-receipt-files-v1';
export const RECEIPT_DEVICE_CACHE_MS=14*24*60*60*1000;
const deviceLimit=200,deviceBytes=100*1024*1024,deviceFileBytes=20*1024*1024;
const savedAt='x-bussan-saved-at',savedUser='x-bussan-user',savedSize='x-bussan-size';
// Reads and saves wait for a running sign-out clear, so a clear never removes a copy saved
// after it (for example by the next person who signs in on this device).
let clearing:Promise<void>=Promise.resolve(),generation=0;
function deviceStore():CacheStorage|null{try{return typeof caches==='undefined'?null:caches;}catch{return null;}}
const deviceKey=(user:string,path:string)=>'https://receipt-cache.invalid/'+encodeURIComponent(user)+'/'+encodeURIComponent(path);

async function readKept(user:string,path:string,now:number):Promise<Blob|null>{
 const store=deviceStore();if(!store)return null;
 try{
  await clearing;
  const kept=await store.open(deviceCacheName),key=deviceKey(user,path),hit=await kept.match(key);
  if(!hit)return null;
  const at=Number(hit.headers.get(savedAt));
  if(!(at>0)||at>now+60000||now-at>RECEIPT_DEVICE_CACHE_MS){await kept.delete(key);return null;}
  const blob=await hit.blob();
  return blob.size?blob:null;
 }catch{return null;}
}

async function keep(user:string,path:string,blob:Blob,now:number,started:number):Promise<void>{
 const store=deviceStore();if(!store||!blob.size||blob.size>deviceFileBytes)return;
 try{
  await clearing;
  // Downloaded before a sign-out: never keep it.
  if(started!==generation)return;
  const kept=await store.open(deviceCacheName);
  await kept.put(deviceKey(user,path),new Response(blob,{headers:{'content-type':blob.type||'application/octet-stream',[savedAt]:String(now),[savedUser]:user,[savedSize]:String(blob.size)}}));
  // A sign-out started while saving: do not leave this copy behind.
  if(started!==generation){await (await store.open(deviceCacheName)).delete(deviceKey(user,path));return;}
  // Drop other users' copies, expired copies, and the oldest beyond the count or size limit.
  const entries:{key:Request;at:number;size:number}[]=[];let total=0;
  for(const key of await kept.keys()){
   const hit=await kept.match(key);const at=Number(hit?.headers.get(savedAt));
   if(!hit||hit.headers.get(savedUser)!==user||!(at>0)||now-at>RECEIPT_DEVICE_CACHE_MS)await kept.delete(key);
   else{const size=Number(hit.headers.get(savedSize))||deviceFileBytes;entries.push({key,at,size});total+=size;}
  }
  entries.sort((a,b)=>a.at-b.at);
  while(entries.length>deviceLimit||total>deviceBytes){const oldest=entries.shift()!;total-=oldest.size;await kept.delete(oldest.key);}
 }catch{/* Storage full or blocked: the next open downloads the file again. */}
}

/** Sign-out removes the receipt copies kept on this device. */
export function clearReceiptFileCache():Promise<void>{
 cache.clear();bytes=0;pending.clear();generation++;
 clearing=clearing.then(async()=>{try{await deviceStore()?.delete(deviceCacheName);}catch{/* Nothing kept. */}});
 return clearing;
}

export async function cachedReceiptBlob(user:string,path:string,download:()=>Promise<Blob>):Promise<Blob>{
 const key=JSON.stringify([user,path]);const old=cache.get(key);
 if(old&&Date.now()-old.at<300000){cache.delete(key);cache.set(key,old);return old.blob;}
 if(old){cache.delete(key);bytes-=old.blob.size;}
 const running=pending.get(key);if(running)return running;
 const started=generation;
 const request=(async()=>{
  const now=Date.now();
  const saved=await readKept(user,path,now);
  const blob=saved??await download();
  if(!saved)await keep(user,path,blob,now,started);
  return blob;
 })().then(blob=>{
  if(blob.size<=limit&&started===generation){
   for(const [id,value] of cache){if(Date.now()-value.at>=300000){bytes-=value.blob.size;cache.delete(id);}}
   while(bytes+blob.size>limit&&cache.size){const id=cache.keys().next().value!;bytes-=cache.get(id)!.blob.size;cache.delete(id);}
   cache.set(key,{blob,at:Date.now()});bytes+=blob.size;
  }
  return blob;
 });
 pending.set(key,request);try{return await request;}finally{pending.delete(key);}
}
