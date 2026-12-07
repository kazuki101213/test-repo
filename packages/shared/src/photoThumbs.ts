// Small list versions of item photos (long edge 400px). Lists show these; the full photo
// (long edge 1600px, about 385KB) is fetched only when it is opened. See app.item_photo_thumb_path.
import {getSupabase} from './supabase';

export const PHOTO_THUMB_EDGE=400;
const PHOTO_THUMB_QUALITY=0.72;

/** sku/uuid.jpg -> sku/thumbs/uuid.jpg (same rule as the database check). */
export function photoThumbPath(storagePath:string):string|null{
 return /^[^/]+(\/[^/]+)*\/[^/]+$/.test(storagePath)?storagePath.replace(/\/([^/]+)$/,'/thumbs/$1'):null;
}

/** Draw an already decoded image at list size and encode it as a small JPEG. */
export function makePhotoThumb(source:CanvasImageSource,width:number,height:number):Promise<Blob>{
 const scale=Math.min(1,PHOTO_THUMB_EDGE/Math.max(width,height,1));
 const canvas=document.createElement('canvas');
 canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
 const context=canvas.getContext('2d');
 if(!context)return Promise.reject(new Error('canvas unavailable'));
 context.fillStyle='#fff';context.fillRect(0,0,canvas.width,canvas.height);
 context.drawImage(source,0,0,canvas.width,canvas.height);
 return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('thumb encode failed')),'image/jpeg',PHOTO_THUMB_QUALITY));
}

export async function uploadPhotoThumb(path:string,blob:Blob):Promise<boolean>{
 const {error}=await getSupabase().storage.from('item-photos').upload(path,blob,{contentType:'image/jpeg',cacheControl:'3600',upsert:false});
 // Someone else already made it: that copy is just as good.
 return !error||/exists|duplicate|409/i.test(String((error as {message?:string;statusCode?:string}).message??'')+String((error as {statusCode?:string}).statusCode??''));
}

const attempted=new Set<string>();
/**
 * An older photo has no small version yet. The list showed the full photo anyway, so make the
 * small version from that loaded image (no extra download) and register it. Failures are silent:
 * the list simply keeps showing the full photo. Each photo is tried once per page load.
 */
export async function addMissingPhotoThumb(photo:{id:string;thumbPath?:string},image:HTMLImageElement):Promise<void>{
 if(!photo.thumbPath||attempted.has(photo.id)||!image.naturalWidth||!image.naturalHeight)return;
 attempted.add(photo.id);
 try{
  const blob=await makePhotoThumb(image,image.naturalWidth,image.naturalHeight);
  if(!await uploadPhotoThumb(photo.thumbPath,blob))return;
  await getSupabase().rpc('register_item_photo_thumb',{p_photo_id:photo.id});
 }catch{/* Not allowed for this person, offline, or the image could not be read: keep the full photo. */}
}
