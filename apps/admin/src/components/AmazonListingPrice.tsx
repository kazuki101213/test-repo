import { useEffect, useRef, useState } from 'react';
import { getSupabase } from '@bussan/shared';
import { followPrice, followSerial, followTargets, todayStartJst, updateMessage, type FollowCandidate, type PriceUpdate } from '../amazonPriceFollow';
import { caretAfterFormat, formatPriceInput, priceDigits } from '../priceInput';
export type ListingPrice={id:string;sku:string;accountId?:'amazon-1'|'amazon-2';sellerSku?:string;price:number|null;error?:string};
const pending=new Map<string,Array<{resolve:(row:ListingPrice)=>void;reject:(e:Error)=>void}>>();
let timer:ReturnType<typeof setTimeout>|undefined;
async function invoke(body:object){
 const {data,error}=await getSupabase().functions.invoke('amazon-listing-price',{body});
 if(error){const response=error.context instanceof Response?await error.context.json().catch(()=>null):null;throw new Error(response?.error||'Amazonの価格を確認できませんでした。再取得してください。');}
 return data;
}
function readPrice(id:string):Promise<ListingPrice>{return new Promise((resolve,reject)=>{
 pending.set(id,[...(pending.get(id)??[]),{resolve,reject}]);
 if(!timer)timer=setTimeout(()=>{timer=undefined;const batch=[...pending.entries()];pending.clear();void(async()=>{for(let start=0;start<batch.length;start+=20){const group=batch.slice(start,start+20);try{const data=await invoke({action:'read',itemIds:group.map(([key])=>key)});for(const[key,listeners]of group){const row=data.rows?.find((r:ListingPrice)=>r.id===key);for(const listener of listeners)row?listener.resolve(row):listener.reject(new Error('価格の取得結果がありません。'));}}catch(e){for(const[,listeners]of group)for(const listener of listeners)listener.reject(e instanceof Error?e:new Error('取得に失敗しました。'));}}})();},40);
 });}
const PRICE_EVENT='amazon-listing-price-updated';
// 2026-12-21 ユーザー指示：拡張機能（Amazonの商品ページ）で反映しても、ここに「価格を反映しました」と出す。
// Edge関数が残した今日の反映の記録（app.amazon_price_updates）を、まとめて読む。
const updateWaiters=new Map<string,Array<(update:PriceUpdate|null)=>void>>();
let updateTimer:ReturnType<typeof setTimeout>|undefined;
function readUpdate(id:string):Promise<PriceUpdate|null>{return new Promise(resolve=>{
 updateWaiters.set(id,[...(updateWaiters.get(id)??[]),resolve]);
 if(!updateTimer)updateTimer=setTimeout(()=>{updateTimer=undefined;const batch=[...updateWaiters.entries()];updateWaiters.clear();void(async()=>{
  for(let start=0;start<batch.length;start+=20){const group=batch.slice(start,start+20); // 20件ずつ（今日の記録が多くても1回の上限を超えないように。Codex指摘）
   let data:unknown[]|null=null,error:unknown=null;try{({data,error}=await getSupabase().from('amazon_price_updates').select('item_id,price,verified,source,created_at').in('item_id',group.map(([key])=>key)).gte('created_at',todayStartJst()).order('created_at',{ascending:false}));}catch(e){error=e;} // 例外でも待っている欄は null で終える（Codex指摘）
   const latest=new Map<string,PriceUpdate>();if(!error)for(const row of (data??[]) as Array<PriceUpdate&{item_id:string}>)if(!latest.has(row.item_id))latest.set(row.item_id,row);
   for(const [key,waiters] of group)for(const done of waiters)done(latest.get(key)??null);
  }
 })();},30);
});}
type FollowResult={done:Array<{serial:string;price:number}>;pending:Array<{serial:string;price:number}>;failed:Array<{serial:string;reason:string}>};
// 古い商品の価格を反映したあと、同じASIN・コンディションで出品中の新しい商品へ「＋1円」ずつ反映する（2026-12-21 ユーザー指示）。
async function applyFollowers(itemId:string,price:number):Promise<FollowResult>{
 const result:FollowResult={done:[],pending:[],failed:[]};
 const columns='id,sku,lot_seq,created_at,asin,condition,status,sales_channel,is_accessory';
 const sb=getSupabase();
 const {data:self,error:selfError}=await sb.from('items').select(columns).eq('id',itemId).maybeSingle();
 if(selfError){result.failed.push({serial:'ほかの商品',reason:'この商品の情報を確認できず、同じASINの商品は変えていません。'});return result;}
 if(!self||!(self as FollowCandidate).asin?.trim()||!(self as FollowCandidate).condition?.trim())return result;
 const {data:rows,error}=await sb.from('items').select(columns).eq('asin',(self as FollowCandidate).asin!.trim()).eq('status','出品中');
 if(error){result.failed.push({serial:'ほかの商品',reason:'同じASINの商品を確認できませんでした。'});return result;}
 const targets=followTargets(self as FollowCandidate,(rows??[]) as FollowCandidate[]);
 for(const target of targets){
  // ＋1円の数え方：Amazonがその価格を受け付けた商品の数で決める（失敗した商品は数えない）。
  const serial=followSerial(target.sku),next=followPrice(price,result.done.length+result.pending.length);
  try{
   const row=await readPrice(target.id);
   if(!row.accountId||row.price==null)throw new Error(row.error||'Amazonの価格を確認できませんでした。');
   if(row.price===next){result.done.push({serial,price:next});window.dispatchEvent(new CustomEvent(PRICE_EVENT,{detail:{itemId:target.id,price:next}}));continue;}
   // 書き込む直前に、その商品がまだ同じASIN・コンディション・出品中で、元の商品より新しいかを確かめ直す（Codex指摘）。
   const {data:fresh,error:freshError}=await sb.from('items').select(columns).eq('id',target.id).maybeSingle();
   if(freshError||!fresh||followTargets(self as FollowCandidate,[fresh as FollowCandidate]).length!==1)throw new Error('商品の情報が変わったため、変えていません。');
   const written=await invoke({action:'write',itemId:target.id,accountId:row.accountId,sellerSku:row.sellerSku,expectedPrice:row.price,price:next});
   let ok=!!written?.verified;
   if(!ok){try{ok=(await readPrice(target.id)).price===next;}catch{/* 受付済みなので書き直さない */}}
   if(ok){result.done.push({serial,price:next});window.dispatchEvent(new CustomEvent(PRICE_EVENT,{detail:{itemId:target.id,price:next}}));}
   else result.pending.push({serial,price:next});
  }catch(e){result.failed.push({serial,reason:e instanceof Error?e.message:'価格を反映できませんでした。'});}
 }
 return result;
}
// 2026-12-21 ユーザー指示：このボタンから開いたAmazonのページだけ、拡張機能が「価格変更」のカードを出す（ふつうに開いたときは出さない）。
export const PRICE_CARD_MARK='#bussan-price';
export default function AmazonListingPrice({itemId,sku,salesChannel,productUrl}:{itemId:string;sku:string;salesChannel:string|null;productUrl?:string}){
 const [listing,setListing]=useState<ListingPrice|null>(null),[value,setValue]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState(''),[update,setUpdate]=useState<PriceUpdate|null>(null);
 const listingRef=useRef<ListingPrice|null>(null),loadedAt=useRef(0),edited=useRef(false),lastRefresh=useRef(0);listingRef.current=listing;
 const root=useRef<HTMLDivElement>(null),lock=useRef(false),readLock=useRef(false),mounted=useRef(true);
 const supported=/^(?:FBA|自己発送|Amazon)(?:[12１２])?$/.test(salesChannel??'');
 // 同じASIN・コンディションの別の商品に自動で反映したとき、その行の表示も新しい価格に合わせる。
 useEffect(()=>{const onUpdated=(event:Event)=>{const detail=(event as CustomEvent<{itemId:string;price:number}>).detail;if(!detail||detail.itemId!==itemId||!mounted.current||lock.current)return;setListing(current=>current?{...current,price:detail.price}:current);setValue(formatPriceInput(String(detail.price)));setError('');setMessage('同じASIN・コンディションの古い商品に合わせて価格を反映しました。');};window.addEventListener(PRICE_EVENT,onUpdated);return()=>window.removeEventListener(PRICE_EVENT,onUpdated);},[itemId]);
 useEffect(()=>{mounted.current=true;readLock.current=false;let active=true;setListing(null);setValue('');setError('');setMessage('');if(!supported)return()=>{mounted.current=false;};const el=root.current;if(!el)return;const observer=new IntersectionObserver(entries=>{if(!entries.some(e=>e.isIntersecting))return;observer.disconnect();void load(()=>active);},{rootMargin:'100px'});observer.observe(el);return()=>{active=false;mounted.current=false;observer.disconnect();};},[itemId,sku,salesChannel]);
 // 拡張機能で反映した記録を、開いたときとアプリのタブに戻ったときに読み直す。反映を確かめた記録なら、表示の価格も合わせる。
 useEffect(()=>{if(!supported)return;let active=true;const refresh=()=>{if(document.visibilityState==='hidden'||Date.now()-lastRefresh.current<1500)return;lastRefresh.current=Date.now(); // focus と visibilitychange が重なっても1回（Codex指摘）
 void readUpdate(itemId).then(next=>{if(!active||!mounted.current)return;setUpdate(next);const shown=listingRef.current;if(next?.verified&&!lock.current&&!edited.current&&shown&&shown.price!==next.price&&Date.parse(next.created_at)>loadedAt.current){setListing({...shown,price:next.price});setValue(formatPriceInput(String(next.price)));}});};refresh();window.addEventListener('focus',refresh);document.addEventListener('visibilitychange',refresh);return()=>{active=false;window.removeEventListener('focus',refresh);document.removeEventListener('visibilitychange',refresh);};},[itemId,supported]);
 async function load(active=()=>mounted.current){if(lock.current||readLock.current)return;readLock.current=true;setBusy(true);setError('');try{const row=await readPrice(itemId);if(active()){loadedAt.current=Date.now();edited.current=false;setListing(row);setValue(row.price==null?'':formatPriceInput(String(row.price)));setError(row.error??'');}}catch(e){if(active())setError(e instanceof Error?e.message:'取得に失敗しました。');}finally{if(active()){readLock.current=false;setBusy(false);}}}
 async function save(){
  if(lock.current||!listing?.accountId)return;
  // カンマ・全角数字が入っていても数字だけを金額として使う（2026-12-21 ユーザー指示「入力エラーにならないで」）。
  const digits=priceDigits(value),price=Number(digits);if(!/^\d+$/.test(digits)||!Number.isSafeInteger(price)||price<1){setError('1円以上の金額を入力してください。');return;}
  lock.current=true;setBusy(true);setError('');setMessage('');
  let verified=false,baseMessage='';
  try{
  try{const result=await invoke({action:'write',itemId,accountId:listing.accountId,sellerSku:listing.sellerSku,expectedPrice:listing.price,price});verified=!!result.verified;edited.current=false;baseMessage=result.verified?'価格を反映しました。':'Amazonが変更を受け付けました。反映を確認中です。';if(mounted.current){setMessage(baseMessage);if(result.verified)setListing({...listing,price});else{const row=await readPrice(itemId);setListing(row);if(row.price===price){verified=true;baseMessage='価格を反映しました。';setMessage(baseMessage);}}}}
  catch(e){if(mounted.current)setError(e instanceof Error?e.message:'価格を反映できませんでした。');}
  // 元の商品の価格がAmazonで反映されたと確かめられたときだけ、新しい商品へ＋1円を反映する（Codex指摘）。
  if(verified){const follow=await applyFollowers(itemId,price);if(mounted.current){const parts=[baseMessage];if(follow.done.length)parts.push(`同じASIN・コンディションの${follow.done.map(d=>`${d.serial}（${d.price.toLocaleString('ja-JP')}円）`).join('、')}にも反映しました。`);if(follow.pending.length)parts.push(`${follow.pending.map(d=>`${d.serial}（${d.price.toLocaleString('ja-JP')}円）`).join('、')}はAmazonが受け付けました。反映を確認中です。`);setMessage(parts.join(''));if(follow.failed.length)setError(`同じASIN・コンディションの${follow.failed.map(f=>`${f.serial}：${f.reason}`).join('、')}`);}}
  }
  finally{lock.current=false;if(mounted.current)setBusy(false);}
 }
 if(!supported)return <span>—</span>;
 return <div className="amazon-listing-price" ref={root}><div className="amazon-listing-price-actions"><form onSubmit={e=>{e.preventDefault();void save();}}><input aria-label={`${sku}のAmazon出品価格`} type="text" inputMode="numeric" autoComplete="off" maxLength={13} value={value} disabled={busy||!listing?.accountId} onChange={e=>{edited.current=true;const input=e.target,raw=input.value,caret=input.selectionStart??raw.length,formatted=formatPriceInput(raw);setValue(formatted);const next=caretAfterFormat(raw,caret,formatted);requestAnimationFrame(()=>{if(document.activeElement===input)input.setSelectionRange(next,next);});}} title={listing?.accountId==='amazon-2'?'Amazon2':'Amazon1'}/><button className="btn primary" type="submit" disabled={busy||!listing?.accountId||priceDigits(value)===''}>{busy?'処理中':'反映'}</button></form>
  {productUrl ? <a className="btn ghost amazon-listing-product-link" href={productUrl.split('#')[0]+PRICE_CARD_MARK} target="_blank" rel="noopener noreferrer" aria-label="Amazonの商品ページを別タブで開く">Amazon</a> : null}</div>
  {listing?.accountId&&<small>{listing.accountId==='amazon-2'?'Amazon2':'Amazon1'}</small>}{error&&<div className="approved-price-error" role="alert">{error}<button type="button" className="inventory-cell-edit" disabled={busy} onClick={()=>void load()}>再取得</button></div>}{message?<div role="status" className="approved-price-message">{message}</div>:update?<div role="status" className="approved-price-message">{updateMessage(update)}</div>:null}</div>;
}
