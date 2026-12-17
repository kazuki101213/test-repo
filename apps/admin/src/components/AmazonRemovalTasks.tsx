// 2026-12-18 ユーザー指示：Amazonの返品は確認なしで自動で返送依頼を出す。出せなかったら、管理者のやることに「返送依頼」を出す。
// セラーセントラルで返送依頼を出したら「完了」（「発送依頼済」と同じ扱いになり、商品は検品中に進む）。
import {useEffect,useRef,useState} from 'react';
import {getSupabase} from '@bussan/shared';
import {productSerial} from '../inventory';
import {deliveryAppUrl} from '../appUrls';
import {useTaskConfirmation} from './TaskConfirmation';
import {errorMessage} from '../errorMessage';

interface RemovalTask {item_id:string;sku:string;lot_seq:number;source_sku:string;account_label:string;model_no:string|null;title:string|null;reason:string|null;created_at:string;deliverer_name:string|null}
const dateText=(value:string)=>new Date(value).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});

export default function AmazonRemovalTasks(){
 const [rows,setRows]=useState<RemovalTask[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState<string|null>(null),[revision,setRevision]=useState(0);
 const lock=useRef(false);
 const {ask,pending,confirmation}=useTaskConfirmation();
 useEffect(()=>{let active=true,inFlight=false;
  async function refresh(){if(inFlight||document.visibilityState==='hidden')return;inFlight=true;
   try{const {data,error}=await getSupabase().rpc('admin_amazon_removal_tasks');if(error)throw error;if(active){setRows(Array.isArray(data)?data as RemovalTask[]:[]);setError('');}}
   catch(cause){if(active)setError(errorMessage(cause));}finally{inFlight=false;}}
  void refresh();const timer=window.setInterval(()=>void refresh(),300000);window.addEventListener('focus',refresh);
  return()=>{active=false;window.clearInterval(timer);window.removeEventListener('focus',refresh);};
 },[revision]);
 async function complete(row:RemovalTask){if(lock.current||busy)return;lock.current=true;setBusy(row.item_id);setError('');
  try{const {error}=await getSupabase().rpc('complete_amazon_removal_task',{p_item_id:row.item_id});if(error)throw error;setRows(current=>current.filter(value=>value.item_id!==row.item_id));setRevision(value=>value+1);}
  catch(cause){setError(errorMessage(cause));}finally{lock.current=false;setBusy(null);}}
 return <>{error&&<li className="error" role="alert">{error}</li>}{rows.map(row=><li key={row.item_id} className="admin-task-card admin-simple-task amazon-removal-task">
  <div className="task-action-details">
   <strong>返送依頼</strong>
   <a href={deliveryAppUrl+'?itemId='+encodeURIComponent(row.item_id)} target="_blank" rel="noopener noreferrer" aria-label="商品の詳細を開く">【{productSerial(row.sku,row.lot_seq)}】</a>
   <span>{row.account_label}</span>
   <small>{dateText(row.created_at)}{row.model_no?`、${row.model_no}`:''}、返送するSKU {row.source_sku}{row.deliverer_name?`、返送先 ${row.deliverer_name}`:''}</small>
   {row.reason&&<p style={{whiteSpace:'pre-wrap',margin:'4px 0 0',flexBasis:'100%'}}>{row.reason}</p>}
  </div>
  <button type="button" className="btn" disabled={busy!==null||pending} onClick={()=>ask('返送依頼：完了',()=>complete(row),'セラーセントラルで返送依頼を出したことを確認してください。完了にすると「発送依頼済」と同じ扱いになり、商品は検品中に進みます。')}>{busy===row.item_id?'更新中…':'完了'}</button>
 </li>)}{confirmation}</>;
}
