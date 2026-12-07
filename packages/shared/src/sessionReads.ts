import {getSupabase} from './supabase';
import {sharedReadCache} from './readCache';
import {stablePhotoUrls} from './photoUrlCache';
export async function sessionRead<T>(key:string,ttl:number,load:(user:string)=>Promise<T>):Promise<T>{
 const {data,error}=await getSupabase().auth.getSession();if(error)throw error;
 const user=data.session?.user.id;if(!user)throw new Error('ログインしてください。');
 return sharedReadCache.read(user,key,ttl,()=>load(user));
}
/** Reuse the signed-in user's still-valid photo display URLs (see photoUrlCache). */
export async function sessionPhotoUrls<T extends {id:string;url:string}>(photos:T[]):Promise<T[]>{
 const {data}=await getSupabase().auth.getSession();
 const user=data.session?.user.id;
 return user?stablePhotoUrls(user,photos):photos;
}
