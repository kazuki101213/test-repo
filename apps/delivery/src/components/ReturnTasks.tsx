import {withTaskPurchaseProducts,type TaskPurchaseReferences} from '@bussan/shared';
import TaskProductLinks from './TaskProductLinks';
import {useEffect,useRef,useState} from 'react';
import {compareWorkStartedAt,readResourceSnapshot,productModelText,salesChannelLabel} from '@bussan/shared';
import {completeDeliveryNotice} from '../api';
type ReturnTask=TaskPurchaseReferences&{id:string;item_id:string;kind:'photo_return'|'photo_approved'|'reply'|'shipping'|'inspection'|'listing_due'|'return_request'|'removal_request';created_at?:string;tracking_recorded_at?:string|null;listing_request_title?:string|null;reason?:string|null;sku:string;lot_seq:number;marketplace_item_id:string|null;marketplace:string|null;marketplace_url:string|null;model_no?:string|null;title?:string|null;sales_channel?:string|null;sales_account_label?:string|null};
const taskOrder={inspection:0,return_request:0,removal_request:0,photo_approved:1,listing_due:1,shipping:2,photo_return:3,reply:4};
const usesTrackingAge = (kind: ReturnTask['kind']) => kind==='inspection'||kind==='photo_approved'||kind==='listing_due';
const orderedTasks=(rows:ReturnTask[])=>[...rows].sort((a,b)=>
 taskOrder[a.kind]-taskOrder[b.kind]
 ||(usesTrackingAge(a.kind)?compareWorkStartedAt(a.tracking_recorded_at,b.tracking_recorded_at):0)
 ||(a.created_at??'').localeCompare(b.created_at??'')
 ||a.id.localeCompare(b.id));
const hour=3_600_000;
const day=24*hour;
const listingTiming={warningHours:120,overdueHours:168,dayOffset:2};
const taskTimings={
 inspection:{warningHours:48,overdueHours:72,dayOffset:1},
 // 返送依頼（2026-11-21 ユーザー指定）：動作確認と同じ表示。依頼した日から数える。
 return_request:{warningHours:48,overdueHours:72,dayOffset:1},
 // Amazonの返送依頼を自動で出せなかったとき（2026-12-18 ユーザー指示）：返送依頼と同じ表示。出せなかった時から数える。
 removal_request:{warningHours:48,overdueHours:72,dayOffset:1},
 photo_approved:listingTiming,
 listing_due:listingTiming,
 shipping:{warningHours:12,overdueHours:24,dayOffset:0},
 photo_return:null,
 reply:null,
};
function taskTiming(row:ReturnTask,now:number){
 const timing=taskTimings[row.kind];
 const started=Date.parse((row.kind==='shipping'||row.kind==='return_request'||row.kind==='removal_request'?row.created_at:row.tracking_recorded_at)??'');
 if(!timing||!Number.isFinite(started))return null;
 const warning=started+timing.warningHours*hour;
 const overdue=started+timing.overdueHours*hour;
 if(now<warning)return {tone:undefined,days:0,nextAt:warning};
 const fullDays=Math.floor((now-started)/day);
 const nextDay=started+(fullDays+1)*day;
 return {
  tone:now>=overdue?'overdue':'warning',
  days:fullDays-timing.dayOffset,
  nextAt:now>=overdue?nextDay:Math.min(overdue,nextDay),
 };
}
const taskTitle={inspection:'動作確認お願いします。',photo_approved:'出品お願いします。',listing_due:'出品お願いします。',shipping:'発送お願いします。',reply:'動作不良への返信があります。',return_request:'返送お願いします。',removal_request:'返送依頼お願いします。',photo_return:'商品写真の修正お願いします。'};
function displayTaskTitle(row:ReturnTask){
 switch(row.kind){
  case 'photo_approved':
  case 'listing_due':return row.listing_request_title||taskTitle[row.kind];
  // 差し戻し・返信は入力されたメッセージをそのまま出す（2026-11-22 ユーザー指定）。空なら固定の文。
  case 'photo_return':
  case 'reply':return row.reason?.trim()||taskTitle[row.kind];
  // Amazon self-shipping reads naturally without the account number ("自己発送2発送…" was wrong).
  case 'shipping':return /^自己発送/.test(row.sales_channel??'')?'自己発送をお願いします。'
   :(row.sales_account_label||salesChannelLabel(row.sales_channel))+taskTitle.shipping;
  default:return taskTitle[row.kind];
 }
}
const pendingWorkStatuses=['受取前','検品中','商品登録前'];

export default function ReturnTasks({staffId}:{staffId:string}){
 const [rows,setRows]=useState<ReturnTask[]>([]),[error,setError]=useState(''),[pending,setPending]=useState<string[]>([]);
 const [now,setNow]=useState(Date.now());
 const [openNotes,setOpenNotes]=useState<string[]>([]);
 const locks=useRef(new Set<string>());
 const completed=useRef(new Set<string>());
 async function complete(row:ReturnTask){
  if(locks.current.has(row.id))return;
  locks.current.add(row.id);setPending(current=>[...current,row.id]);setError('');
  try{
   await completeDeliveryNotice(row.id,row.item_id);
   completed.current.add(row.id);
   setRows(current=>current.filter(entry=>entry.id!==row.id));
   if(row.kind==='reply')window.location.assign('?itemId='+encodeURIComponent(row.item_id)+'&openComments=1');
  }catch(cause){setError((cause as {message?:string})?.message||'案内を完了できませんでした。');}
  finally{locks.current.delete(row.id);setPending(current=>current.filter(id=>id!==row.id));}
 }
 useEffect(()=>{
  let active=true,reading=false,queued=false,lastRead=0;
  async function refresh(force=false){
   if(!active)return;
   if(reading){if(force)queued=true;return;}
   if(!force&&Date.now()-lastRead<60000)return;
   reading=true;lastRead=Date.now();
   try{const next=await withTaskPurchaseProducts(await readResourceSnapshot<ReturnTask>('delivery_work_tasks'));if(active){setRows(next.filter(row=>!completed.current.has(row.id)));setNow(Date.now());setError('');}}
   catch(cause){if(active)setError((cause as {message?:string})?.message||'やることを読み込めませんでした。');}
   finally{reading=false;if(queued&&active){queued=false;void refresh(true);}}
  }
  const visible=()=>{if(document.visibilityState==='visible'){setNow(Date.now());void refresh();}};
  const changed=()=>void refresh(true);
  const workflowChanged=(event:Event)=>{
   const item=(event as CustomEvent<{id:string;status:string;inspected?:boolean;malfunction_reported?:boolean;product_registered_at?:string|null;listed_on?:string|null;shipped_on?:string|null;sold_on?:string|null}>).detail;
   if(!item)return;
   setRows(current=>current.filter(row=>{
    if(row.item_id!==item.id)return true;
    switch(row.kind){
     case 'inspection':return ['受取前','検品中'].includes(item.status)&&!item.inspected&&!item.malfunction_reported;
     case 'return_request':return item.status==='動作不良';
     case 'removal_request':return item.status==='Amazon返送依頼';
     case 'listing_due':return pendingWorkStatuses.includes(item.status)&&!item.listed_on&&!item.sold_on;
     case 'photo_approved':return item.status==='商品登録前'&&!item.product_registered_at&&!item.sold_on;
     case 'shipping':return ['取引中','販売済'].includes(item.status)&&!item.shipped_on;
     default:return true;
    }
   }));
  };
  void refresh(true);
  window.addEventListener('focus',visible);document.addEventListener('visibilitychange',visible);
  window.addEventListener('delivery-return-tasks-changed',changed);window.addEventListener('delivery-item-workflow-changed',workflowChanged);
  return()=>{active=false;window.removeEventListener('focus',visible);document.removeEventListener('visibilitychange',visible);window.removeEventListener('delivery-return-tasks-changed',changed);window.removeEventListener('delivery-item-workflow-changed',workflowChanged);};
 },[staffId]);
 useEffect(()=>{
  const next=rows.reduce((earliest,row)=>Math.min(earliest,taskTiming(row,now)?.nextAt??Infinity),Infinity);
  if(!Number.isFinite(next))return;
  const timer=window.setTimeout(()=>setNow(Date.now()),Math.max(0,next-Date.now()));
  return()=>window.clearTimeout(timer);
 },[rows,now]);
 return <>{error&&<li className="error" role="alert">{error}</li>}{orderedTasks(rows).map(row=>{
  const timing=taskTiming(row,now);
  const tone=timing?.tone;
  if(row.kind==='listing_due'&&!tone)return null;
  const baseTitle=displayTaskTitle(row),elapsed=timing&&timing.days>0?`(${timing.days}日経過)`:'';
  // PCでは1行目（題名＋経過日数）だけを出し、続きは「説明あり」で開く（2026-12-02 ユーザー指定）。スマホは全文を出す。
  // 番号だけの行（例：【2527】【t1253083306】【BDZ-ZW1500】）は題名にせず、最初の文の行を題名にする。
  const titleLines=baseTitle.split('\n'),headIndex=Math.max(0,titleLines.findIndex(line=>line.trim()&&!/^(\s*【[^】]*】)+\s*$/.test(line)));
  const titleBefore=titleLines.slice(0,headIndex).join('\n');
  const titleHead=titleLines[headIndex]+elapsed,titleRest=titleLines.slice(headIndex+1).join('\n');
  const noteOpen=openNotes.includes(row.id);
  const inventoryUrl='?itemId='+encodeURIComponent(row.item_id)+(row.kind==='return_request'?'&openComments=1':'');
  const model=row.kind==='inspection'||row.kind==='return_request'||row.kind==='removal_request'
   ? productModelText({model_no:row.model_no??null,title:row.title??'',marketplace:row.marketplace??''})
   : '';
  return <li key={row.id} className={'delivery-return-task'+(row.kind==='shipping'?' delivery-shipping-task':'')} data-deadline={tone}>
  <div className="delivery-return-content" data-note-open={noteOpen||undefined}><strong title={baseTitle+elapsed} tabIndex={0}>{titleBefore&&<span className="delivery-task-title-before">{titleBefore+'\n'}</span>}<span className="delivery-task-title-head">{titleHead}</span>{titleRest&&<><span className="delivery-task-title-break">{'\n'}</span><span className="delivery-task-title-rest">{titleRest}</span></>}</strong>
   {(titleBefore||titleRest)&&<button type="button" className="delivery-task-note-toggle" aria-expanded={noteOpen} onClick={()=>setOpenNotes(current=>noteOpen?current.filter(id=>id!==row.id):[...current,row.id])}>{noteOpen?'説明を閉じる':'説明あり'}</button>}
   <div className="delivery-return-details"><a href={inventoryUrl}>【{row.sku.match(/^(\d+[a-z]*)(?:[-_]|$)/i)?.[1]?.toLowerCase()||row.lot_seq}】</a>
    <TaskProductLinks products={row.purchase_products} fallback={row}/><span className="delivery-task-info">{model&&model!=='—'?`${model}、${row.sku}`:row.sku}</span></div>
  </div>
  {row.kind==='reply'?<button type="button" className="btn" disabled={pending.includes(row.id)} onClick={()=>void complete(row)}>{pending.includes(row.id)?'更新中…':'確認'}</button>:<a className="btn" href={inventoryUrl}>確認</a>}
 </li>;})}</>;
}
