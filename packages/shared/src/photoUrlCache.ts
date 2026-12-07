// Metadata is always fetched fresh; reuse only an immutable file's still-valid display URL.
// A reused URL lets the browser serve the photo from its own cache instead of
// downloading it again from Storage (each new signed URL is a new download).
// The server signs list URLs for 3 hours; reuse them for 2.5 hours, across reloads.
export const PHOTO_URL_REUSE_MS=150*60*1000;
const storageKey='bussan-photo-urls-v1',limit=1000;
type Entry={url:string;until:number};
let urls:Map<string,Entry>|null=null;
function store():Storage|null{try{return typeof localStorage==='undefined'?null:localStorage;}catch{return null;}}
function load(now:number):Map<string,Entry>{
 if(urls)return urls;
 urls=new Map();
 try{
  const saved=JSON.parse(store()?.getItem(storageKey)??'[]');
  if(Array.isArray(saved))for(const row of saved){
   if(Array.isArray(row)&&typeof row[0]==='string'&&typeof row[1]?.url==='string'&&typeof row[1]?.until==='number'&&row[1].until>now
     &&row[1].until<=now+PHOTO_URL_REUSE_MS)urls.set(row[0],{url:row[1].url,until:row[1].until});
  }
 }catch{/* A damaged saved cache only costs a fresh download. */}
 return urls;
}
function save(){try{store()?.setItem(storageKey,JSON.stringify([...(urls??[])]));}catch{/* Storage full or blocked. */}}
export function stablePhotoUrls<T extends {id:string;url:string;thumbUrl?:string}>(user:string,photos:T[],now=Date.now()):T[]{
 const cache=load(now);let changed=false;
 for(const [key,value] of cache)if(value.until<=now){cache.delete(key);changed=true;}
 const stable=(id:string,url:string)=>{
  const key=JSON.stringify([user,id,url.split('?')[0]]),old=cache.get(key);
  if(old&&old.until>now)return old.url;
  cache.set(key,{url,until:now+PHOTO_URL_REUSE_MS});changed=true;
  while(cache.size>limit)cache.delete(cache.keys().next().value!);
  return url;
 };
 const result=photos.map(photo=>{
  const url=stable(photo.id,photo.url);
  // The small list version is reused the same way, so lists stay in the browser cache too.
  const thumbUrl=photo.thumbUrl?stable(photo.id+'#thumb',photo.thumbUrl):undefined;
  return url===photo.url&&thumbUrl===photo.thumbUrl?photo:{...photo,url,...(thumbUrl?{thumbUrl}:{})};
 });
 if(changed)save();
 return result;
}
export const clearPhotoUrlCache=()=>{urls=new Map();try{store()?.removeItem(storageKey);}catch{/* Nothing saved. */}};
