import {useRef,useState} from 'react';
import type {DeliveryTask,WorkflowButton} from '@bussan/shared';
import {setAccessoryInspection} from '../api';
import WorkflowConfirmation from './WorkflowConfirmation';

// 2026-12-31 ユーザー指示：本体とリモコンの動作確認は別々。付属品の行にも自分の「検品完了」を出す（本体のボタンでは済みにならない）。
export default function AccessoryInspection({item,onChanged,onError}:{item:DeliveryTask;onChanged:()=>Promise<void>;onError:(message:string|null)=>void}){
 const [confirming,setConfirming]=useState<WorkflowButton|null>(null),[busy,setBusy]=useState(false);
 const lock=useRef(false);
 if(item.accessory_inspection!=='pending'&&item.accessory_inspection!=='done')return null;
 const done=item.accessory_inspection==='done';
 async function save(){
  if(lock.current)return;
  lock.current=true;setBusy(true);onError(null);
  try{await setAccessoryInspection(item.id,!done);await onChanged();}
  catch(cause){onError((cause as {message?:string}|null)?.message||'付属品の検品を保存できませんでした。画面を再読み込みして確認してください。');}
  finally{lock.current=false;setBusy(false);setConfirming(null);}
 }
 return <div className="accessory-inspection">
  {done?<><span className="accessory-inspection-done">検品済み</span><button type="button" className="btn" data-direction="back" disabled={busy} aria-label={`付属品「${item.title}」の検品完了を取り消す`} onClick={()=>setConfirming({key:'inspection_cancel',label:`付属品「${item.title}」の検品完了取消`})}>検品完了取消</button></>
   :<button type="button" className="btn" data-direction="forward" disabled={busy} aria-label={`付属品「${item.title}」を検品完了にする`} onClick={()=>setConfirming({key:'inspection_complete',label:`付属品「${item.title}」の検品完了`,confirmation:'この付属品だけの記録です。本体は変わりません。'})}>検品完了</button>}
  {confirming&&<WorkflowConfirmation button={confirming} busy={busy} onConfirm={()=>void save()} onCancel={()=>setConfirming(null)}/>}
 </div>;
}
