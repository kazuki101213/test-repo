import {withTaskPurchaseProducts,type TaskPurchaseReferences} from '@bussan/shared';
import TaskProductLinks from './TaskProductLinks';
import {useEffect,useState} from 'react';
import {compareWorkStartedAt,getSupabase,pollWhileInUse,productModelText,readResourceSnapshot,siteDisplayName} from '@bussan/shared';
import {productSerial} from '../inventory';
import {deliveryAppUrl} from '../appUrls';
type ShippingReminder=TaskPurchaseReferences&{id:string;item_id:string;action_item_id?:string;sku:string;lot_seq:number;sales_channel:string;marketplace:string|null;marketplace_item_id:string|null;marketplace_url:string|null;created_at?:string;purchase_account_label?:string|null;model_no?:string|null;title?:string;waiting_for_parts?:boolean;inspection_done?:boolean|null};
const DAY_MS=24*60*60*1000;

function inspectionReminderDays(trackingRecordedAt:string|undefined,checkedAt:number){
 const recordedAt=trackingRecordedAt?Date.parse(trackingRecordedAt):NaN;
 if(!Number.isFinite(recordedAt))return 2;
 // The card appears after three full days and starts at “2日経過”.
 // A body or accessory shown beside its overdue partner can be newer, so its own count may be smaller.
 return Math.max(0,Math.floor((checkedAt-recordedAt)/DAY_MS)-1);
}

export default function ShippingReminderTasks({kind='shipping'}:{kind?:'shipping'|'inspection'}={}){
 const [{rows,checkedAt},setSnapshot]=useState<{rows:ShippingReminder[];checkedAt:number}>({rows:[],checkedAt:0});
 const [error,setError]=useState('');
 const [overdue,setOverdue]=useState<Map<string,{level:string;reason:string}>>(new Map());
 useEffect(()=>{
  let active=true,reading=false,lastRead=-Infinity;
  async function refresh(){
   if(reading||document.visibilityState==='hidden')return;reading=true;lastRead=Date.now();
   try{const next=await withTaskPurchaseProducts(await readResourceSnapshot<ShippingReminder>(kind==='inspection'?'admin_inspection_tasks':'admin_shipping_tasks'));if(active){setSnapshot({rows:kind==='inspection'?[...next].sort((a,b)=>compareWorkStartedAt(a.created_at,b.created_at)||a.id.localeCompare(b.id)):next,checkedAt:Date.now()});setError('');}}
   catch(cause){if(active)setError((cause as {message?:string})?.message||(kind==='inspection'?'動作確認待ちを読み込めませんでした。':'発送待ちを読み込めませんでした。'));}
   finally{reading=false;}
  }
  const visible=()=>{if(Date.now()-lastRead>=30000)void refresh();};
  void refresh();const stop=pollWhileInUse(visible,300000);
  window.addEventListener('focus',visible);document.addEventListener('visibilitychange',visible);
  return()=>{active=false;stop();window.removeEventListener('focus',visible);document.removeEventListener('visibilitychange',visible);};
 },[kind]);
 // 2026-12-04 ユーザー指示：受取評価の遅れは別の一覧にせず、同じ商品の「動作確認」のカードに書き添える（動作確認できていない＝受取評価していない）。
 useEffect(()=>{
  if(kind!=='inspection')return;
  let active=true;
  async function read(){
   try{const {data,error}=await getSupabase().rpc('receipt_overdue_report_items');if(error)throw error;
    const map=new Map<string,{level:string;reason:string}>();
    for(const item of (Array.isArray(data)?data:[]) as {item_id?:string;level?:string;reason?:string}[])if(item.item_id&&item.level)map.set(item.item_id,{level:item.level,reason:item.reason??''});
    if(active)setOverdue(map);}
   catch{/* 受取評価の報告が読めなくても動作確認のカードは出す */}
  }
  void read();const stop=pollWhileInUse(()=>void read(),300000);
  return()=>{active=false;stop();};
 },[kind]);
 const receiptOf=(row:ShippingReminder)=>[row.marketplace_item_id,...(row.purchase_products??[]).map(p=>p.marketplace_item_id)].map(id=>id?overdue.get(id):undefined).find(Boolean);
 // 2026-12-04 ユーザー指示：動作確認は、受取評価の遅れ→注意→それ以外の順。その中は今までどおり経過日数の多い順。
 const rank=(row:ShippingReminder)=>{if(row.inspection_done)return 3;const level=receiptOf(row)?.level;return level==='遅れ'?0:level==='注意'?1:2;};
 const ordered=kind==='inspection'?rows.map((row,index)=>({row,index})).sort((a,b)=>rank(a.row)-rank(b.row)||a.index-b.index).map(entry=>entry.row):rows;
 // 2026-12-06 ユーザー指示：同じ番号（例：2564）の本体と付属品を別々のサイトで買ったときは、動作確認を1枚のカードにまとめ、
 // 見出しを「動作確認ヤフオク1…／動作確認メルカリ2…」のように仕入れ先ごとに並べる（同じ見出しは1行）。並びは一番上の行の位置。
 const groups:ShippingReminder[][]=[];
 if(kind==='inspection'){
  const bySerial=new Map<string,ShippingReminder[]>();
  for(const row of ordered){const key=productSerial(row.sku,row.lot_seq);const group=bySerial.get(key);if(group)group.push(row);else{const next=[row];bySerial.set(key,next);groups.push(next);}}
 }else for(const row of ordered)groups.push([row]);
 return <>{error&&<li className="error" role="alert">{error}</li>}{groups.map(group=>{
  const row=group[0]!;
  const inspection=kind==='inspection';
  const inventory=deliveryAppUrl+'?itemId='+encodeURIComponent(row.item_id);
  const receipts=inspection?[...new Map(group.map(receiptOf).filter((value):value is {level:string;reason:string}=>Boolean(value)).map(value=>[value.level+value.reason,value])).values()]:[];
  return <li key={row.id} className="admin-task-card admin-simple-task admin-shipping-reminder admin-task-overdue">
  <div className="task-action-details listing-task-details">
   {[...new Map(group.map(part=>{
    const supplier=part.purchase_account_label || siteDisplayName(part.marketplace) || '仕入先未登録';
    const done=Boolean(inspection&&part.inspection_done);
    const pendingParts=Boolean(inspection&&!done&&part.waiting_for_parts);
    // 2026-12-31 ユーザー指示：本体とリモコンは別々の確認。片方が残っている間は、済んだ方も「検品済み」と付けて一緒に出す。
    const heading=done?`動作確認${supplier}(検品済み)`:inspection?`動作確認${supplier}(${inspectionReminderDays(part.created_at,checkedAt)}日経過)${pendingParts?'※':''}`:part.sales_channel+'発送(24時間経過)';
    return [heading,{heading,pendingParts}] as const;
   })).values()].map(({heading,pendingParts})=><strong key={heading} title={pendingParts?'本体・付属品の追跡番号または到着確認がそろっていません。':undefined}>{heading}</strong>)}
   <span className="task-id-line"><a href={inventory} target="_blank" rel="noopener noreferrer" aria-label={inspection?'動作確認する商品の在庫を開く':'発送する商品の在庫を開く'}>【{productSerial(row.sku,row.lot_seq)}】</a><TaskProductLinks products={row.purchase_products} fallback={row}/></span>
   {group.map(part=>{
    const model=inspection?productModelText({model_no:part.model_no??null,title:part.title??'',marketplace:part.marketplace??''}):'';
    return <small key={part.id}>{inspection?`${model==='—'?'型番未登録':model}、${part.sku}${group.some(other=>other.inspection_done)?part.inspection_done?'（検品済み）':'（未検品）':''}`:part.sku}</small>;
   })}
   {receipts.map(receipt=><small key={receipt.level+receipt.reason} className="receipt-overdue-note">受取評価：{receipt.level}（{receipt.reason}）</small>)}
  </div>
  <a className="btn" href={deliveryAppUrl+'?itemId='+encodeURIComponent(row.action_item_id ?? row.item_id)} target="_blank" rel="noopener noreferrer">確認</a>
 </li>;})}</>;
}
