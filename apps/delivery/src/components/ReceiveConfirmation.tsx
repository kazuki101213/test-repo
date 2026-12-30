import {useEffect,useRef,useState} from 'react';
import type {DeliveryTask,WorkflowButton} from '@bussan/shared';
import {fetchReceiveMissingTracking,receiveInventoryItem} from '../api';
import type {ReceiveMissingTracking} from '../api';
import {normalizeTrackingInput,trackingInputError} from './InlineFieldEditor';
import WorkflowConfirmation from './WorkflowConfirmation';

const messageOf=(cause:unknown,fallback:string)=>cause instanceof Error?cause.message:typeof cause==='object'&&cause&&'message' in cause&&typeof cause.message==='string'?cause.message:fallback;

// 2026-12-30 ユーザー指示：追跡番号が空の商品は、受取の確認画面で番号を入れるまで受取を確定できない。
// 本体だけでなく、結び付いた付属品の番号が空のときも、ここで一緒に入れる。
export default function ReceiveConfirmation({button,task,requestId,onReceived,onCancel}:{button:WorkflowButton;task:DeliveryTask;requestId:string;onReceived:()=>Promise<void>;onCancel:()=>void}){
 const [missing,setMissing]=useState<ReceiveMissingTracking[]|null>(null),[values,setValues]=useState<Record<string,string>>({});
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const lock=useRef(false);
 useEffect(()=>{
  let active=true;
  fetchReceiveMissingTracking(task.id).then(rows=>{if(active)setMissing(rows);})
   .catch(cause=>{if(active)setError(messageOf(cause,'追跡番号を確認できませんでした。')+' 閉じて、もう一度「受取」を押してください。');});
  return()=>{active=false;};
 },[task.id]);
 const numberOf=(row:ReceiveMissingTracking)=>normalizeTrackingInput(values[row.item_id]??'');
 const ready=missing!==null&&missing.every(row=>!trackingInputError(numberOf(row)));
 async function receive(){
  if(lock.current||!missing||!ready)return;
  lock.current=true;setBusy(true);setError('');
  try{
   await receiveInventoryItem(task,Object.fromEntries(missing.map(row=>[row.item_id,numberOf(row)])),requestId);
   await onReceived();
   onCancel();
  }catch(cause){setError(messageOf(cause,'受取を登録できませんでした。画面を再読み込みして確認してください。'));}
  finally{lock.current=false;setBusy(false);}
 }
 return <WorkflowConfirmation button={button} busy={busy} confirmDisabled={!ready} onConfirm={()=>void receive()} onCancel={onCancel}>
  {missing===null&&!error&&<p className="muted" role="status">追跡番号を確認中…</p>}
  {missing!==null&&missing.length>0&&<>
   <p>追跡番号が入っていません。入れると受取できます。</p>
   {missing.map(row=>{
    const label=missing.length>1||row.is_accessory?`追跡番号（${row.is_accessory?'付属品：':'本体：'}${row.title}）`:'追跡番号';
    const problem=(values[row.item_id]??'').trim()?trackingInputError(numberOf(row)):null;
    return <label key={row.item_id} className="work-date-field">{label}<input type="text" value={values[row.item_id]??''} required maxLength={60}
     autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} disabled={busy} placeholder="例：1234-5678-9012"
     onChange={event=>{const value=event.target.value;setValues(current=>({...current,[row.item_id]:value}));}}/>
     {problem&&<span className="error" role="alert">{problem}</span>}</label>;
   })}
   <p className="muted">番号のない発送（定形外郵便など）のときは、仕入担当者に連絡してください。</p>
  </>}
  {error&&<p className="error" role="alert">{error}</p>}
 </WorkflowConfirmation>;
}
