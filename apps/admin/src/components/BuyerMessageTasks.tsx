// 2026-12-13 ユーザー指示：Amazonの購入者から連絡があったら、管理者のやることに出す（返信したら「完了」）。
// 連絡は、Amazonの通知メールが届くGmailの自動処理（Google Apps Script）がアプリへ送る。
import {useEffect,useRef,useState} from 'react';
import {getSupabase,readResourceSnapshot} from '@bussan/shared';
import {productSerial} from '../inventory';
import {deliveryAppUrl} from '../appUrls';
import {useTaskConfirmation} from './TaskConfirmation';
import {errorMessage} from '../errorMessage';
import {adminTaskNotice} from '../taskNotice';

interface BuyerMessage {id:string;account_label:string|null;buyer_name:string|null;message:string|null;order_id:string|null;asin:string|null;item_id:string|null;sku:string|null;lot_seq:number|null;model_no:string|null;deliverer_name:string|null;received_at:string;reply_draft?:string|null}
const receivedText=(value:string)=>new Date(value).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});

export default function BuyerMessageTasks(){
 const [rows,setRows]=useState<BuyerMessage[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState<string|null>(null),[revision,setRevision]=useState(0),[copied,setCopied]=useState<string|null>(null);
 const lock=useRef(false);const noticeHandled=useRef(false);
 const {ask,pending,confirmation}=useTaskConfirmation();
 useEffect(()=>{let active=true,inFlight=false;
  async function refresh(){if(inFlight||document.visibilityState==='hidden')return;inFlight=true;try{const data=await readResourceSnapshot<BuyerMessage>('buyer_messages');if(active){setRows([...data].sort((a,b)=>a.received_at.localeCompare(b.received_at)));setError('');}}catch(cause){if(active)setError(errorMessage(cause));}finally{inFlight=false;}}
  void refresh();const timer=window.setInterval(()=>void refresh(),300000);window.addEventListener('focus',refresh);return()=>{active=false;window.clearInterval(timer);window.removeEventListener('focus',refresh);};
 },[revision]);
 useEffect(()=>{
  const notice=adminTaskNotice();
  if(noticeHandled.current||notice?.kind!=='buyer_message'||!notice.taskId||!rows.length)return;
  noticeHandled.current=true;
  document.getElementById('admin-buyer-message-'+notice.taskId)?.scrollIntoView({block:'center'});
 },[rows]);
 // 2026-12-18 返信文の下書き（Geminiで作ったもの）をコピーして、セラーセントラルに貼って送る。
 async function copyDraft(row:BuyerMessage){if(!row.reply_draft)return;try{await navigator.clipboard.writeText(row.reply_draft);setCopied(row.id);window.setTimeout(()=>setCopied(current=>current===row.id?null:current),2000);}catch{setError('コピーできませんでした。下書きを長押しして選んでください。');}}
 async function complete(row:BuyerMessage){if(lock.current||busy)return;lock.current=true;setBusy(row.id);setError('');try{const {error}=await getSupabase().rpc('complete_buyer_message',{p_id:row.id});if(error)throw error;setRows(current=>current.filter(value=>value.id!==row.id));setRevision(value=>value+1);}catch(cause){setError(errorMessage(cause));}finally{lock.current=false;setBusy(null);}}
 return <>{error&&<li className="error" role="alert">{error}</li>}{rows.map(row=><li key={row.id} id={'admin-buyer-message-'+row.id} className="admin-task-card admin-simple-task buyer-message-task">
  <div className="task-action-details">
   <strong>購入者から連絡</strong>
   {row.item_id&&row.sku?<a href={deliveryAppUrl+'?itemId='+encodeURIComponent(row.item_id)} target="_blank" rel="noopener noreferrer" aria-label="商品の詳細を開く">【{productSerial(row.sku,row.lot_seq??0)}】</a>:null}
   <span>{row.buyer_name||'購入者'}様{row.account_label?`（${row.account_label}）`:''}</span>
   <small>{receivedText(row.received_at)}{row.order_id?`、注文 ${row.order_id}`:''}{row.model_no?`、${row.model_no}`:''}{row.sku?`、${row.sku}`:''}{row.deliverer_name?`、納品 ${row.deliverer_name}`:''}</small>
   {row.message&&<p style={{whiteSpace:'pre-wrap',margin:'4px 0 0',flexBasis:'100%'}}>{row.message}</p>}
   {row.reply_draft&&<div className="buyer-message-draft" style={{flexBasis:'100%',marginTop:6,padding:'6px 8px',borderRadius:6,background:'var(--surface-2, rgba(127,127,127,.12))'}}>
    <small style={{display:'block',fontWeight:600,marginBottom:2}}>返信文の下書き（AI・送る前に確かめてください）</small>
    <p style={{whiteSpace:'pre-wrap',margin:0,userSelect:'text'}}>{row.reply_draft}</p>
    <button type="button" className="btn" style={{marginTop:4}} onClick={()=>void copyDraft(row)} aria-label="返信文の下書きをコピー">{copied===row.id?'コピーしました':'コピー'}</button>
   </div>}
  </div>
  <button type="button" className="btn" disabled={busy!==null||pending} onClick={()=>ask('購入者から連絡：完了',()=>complete(row),'Amazonのセラーセントラルで購入者に返信したことを確認してください。この操作はアプリ内のやることを完了します。')}>{busy===row.id?'更新中…':'完了'}</button>
 </li>)}{confirmation}</>;
}
