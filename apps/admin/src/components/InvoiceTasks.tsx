import PackingPhotoTasks from './PackingPhotoTasks';
import { readResourceSnapshot, staffDisplayName, deliveryStaffOptions } from '@bussan/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getSupabase, yen } from '@bussan/shared';
import type { InvoiceReceipt, Staff } from '@bussan/shared';
import MalfunctionTasks from './MalfunctionTasks';
import SpareShippingTasks from './SpareShippingTasks';
import PackedSummary from './PackedSummary';
import PhotoReviewTasks from './PhotoReviewTasks';
import ShippingReminderTasks from './ShippingReminderTasks';
import { adminTaskNotice } from '../taskNotice';
import DeliveryInvoices from '../../../delivery/src/pages/Invoices';
import type { InvoiceReviewState } from '../../../delivery/src/pages/Invoices';
import type { InvoiceSnapshot } from '../../../delivery/src/invoices';
import { useTaskConfirmation } from './TaskConfirmation';
import './InvoiceReview.css';
import ReceiptAiCheck, { ReceiptAiBadge } from './ReceiptAiCheck';
import StalledItemsPreview, { type LineTextState } from './StalledItemsPreview';
// 2026-11-30：予備の購入の受取評価は拡張機能が自動でしないので、管理者のやることに出す（本体の分は拡張機能が自動評価）。
import ReceiptEvaluationTasks from './ReceiptEvaluationTasks';
// 2026-12-13：Amazonの購入者からの連絡（返信が要るので、やることのいちばん上に出す）。
import BuyerMessageTasks from './BuyerMessageTasks';
import AmazonRemovalTasks from './AmazonRemovalTasks';


interface Approval { approved_at:string; expense_id:string }
interface Invoice {
 id:string; staff_id:string; billing_month:string; issued_on:string; total:number; version:number; updated_at:string; note:string;
 snapshot:InvoiceSnapshot;
 delivery_invoice_approvals:Approval|Approval[]|null;
}
interface Submission {staff_id:string;billing_month:string;files:Omit<InvoiceReceipt,'url'>[];version:number;submitted_at:string}
interface Person {staff_id:string;details:{issuer_name:string}}
interface Task {id:string;staff_id:string;month:string;name:string;updated:string;invoice?:Invoice;receipts?:Submission}
const approval=(row?:Invoice)=>row?(Array.isArray(row.delivery_invoice_approvals)?row.delivery_invoice_approvals[0]:row.delivery_invoice_approvals):null;
const messageOf=(e:unknown)=>e instanceof Error?e.message:(e as {message?:string})?.message??'処理に失敗しました。';
const nextMonthTenth=(month:string)=>{const date=new Date(month+'T00:00:00Z');date.setUTCMonth(date.getUTCMonth()+1,10);return date.toISOString().slice(0,10);};
const approvalNotice=(state:unknown)=>{
 if(state==='sent')return '公式LINEが送信を受け付けました。';
 if(state==='pending'||state==='sending')return '担当者への公式LINE通知を送信します。';
 if(state==='waiting_link')return '公式LINE通知は担当者の連携待ちです。';
 if(state==='link_changed')return '担当者のLINE連携が変わったため、通知を保留しました。';
 if(state==='failed')return '公式LINE通知を送信できませんでした。';
 return '公式LINE通知の状況を取得できませんでした。';
};

async function fetchTasks():Promise<Task[]> {
 return [...await readResourceSnapshot<Task>('invoice_tasks')].sort((a,b)=>b.updated.localeCompare(a.updated));
}

const ignoreInvoiceNavigation = () => {};
function InvoiceReview({task,staff,onClose,onApproved,onSaved,onRenamed}:{task:Task;staff:Staff;onClose:()=>void;onApproved:(lineNotice:string)=>void;onSaved?:()=>void;onRenamed?:()=>void}) {
 const dialog=useRef<HTMLDialogElement>(null);
 const [busy,setBusy]=useState(false);
 const {ask,pending,confirmation}=useTaskConfirmation();
 const [documents,setDocuments]=useState<InvoiceReviewState>({invoice:null,receiptVersion:task.receipts?.version??null,busy:false,dirty:false,ready:false});
 const updateDocuments=useCallback((state:InvoiceReviewState)=>setDocuments(state),[]);
 const invoice=documents.invoice;const approved=approval(task.invoice)||invoice?.approved_at;
 // 2026-12-04 照合が配送費の名前を直したとき、編集中なら開き直さない（未保存の内容を消さないため）。
 const [renamedWhileEditing,setRenamedWhileEditing]=useState(false);
 const [lineText,setLineText]=useState<LineTextState>({edited:null,invalid:null});
 const dirtyRef=useRef(false);dirtyRef.current=documents.dirty||documents.busy||busy;
 const renamed=()=>{if(dirtyRef.current)setRenamedWhileEditing(true);else onRenamed?.();};
 const close=()=>{if(busy||documents.busy)return;if(documents.dirty&&!window.confirm('保存していない変更を破棄しますか？'))return;onClose();};
 useEffect(()=>{const el=dialog.current;el?.showModal();return()=>el?.close();},[]);
 async function approve(){
  if(!invoice||!documents.ready||documents.dirty||busy||documents.busy)return;
  if(lineText.invalid)throw new Error(lineText.invalid);
  setBusy(true);
  try{
   // 2026-12-06 公式LINEの文を変えたときはその文を、変えていなければ控えを消してから承認する（承認の時点で控えの文を送る）。
   const saved=await getSupabase().rpc('save_invoice_approval_line_text',{p_invoice:invoice.id,p_version:invoice.version,p_text:lineText.edited});
   if(saved.error)throw new Error(messageOf(saved.error));
   const {error}=await getSupabase().rpc('approve_invoice_documents',{p_invoice:invoice.id,p_version:invoice.version,p_receipt_version:documents.receiptVersion,p_incurred_on:nextMonthTenth(task.month)});
   if(error)throw new Error(messageOf(error));
   let lineState:unknown;
   try {
    const result=await getSupabase().rpc('invoice_approval_line_status',{p_invoice:invoice.id});
    if(!result.error)lineState=result.data;
   } catch { /* Approval succeeded independently of this status read. */ }
   onApproved(approvalNotice(lineState));
  }finally{setBusy(false);}
 }
  /* 2026-12-03 ユーザー指示：領収書の写真をGeminiで読み、金額と送料（着払い・クリックポスト）を自動で照合して出す。承認は今までどおり手で。 */
  /* 2026-12-06 ユーザー指示：作成日・保存・承認・閉じるの列はいちばん上。領収書の自動照合は備考欄の下に出す。 */
 const afterToolbar=<>
  {renamedWhileEditing&&<p className="error" role="status">配送費の名前を自動で直しました。編集中の内容を保存してから開き直すと、新しい名前が出ます。</p>}
 </>;
  /* 2026-12-06 ユーザー指示：公式LINEで送る一覧（カード）は、領収書の自動照合の下に出す。 */
 const afterNote=<>
  <ReceiptAiCheck staffId={task.staff_id} month={task.month.slice(0,7)} revision={documents.receiptVersion??0} onRenamed={renamed}/>
  {!approved&&<StalledItemsPreview staffId={task.staff_id} disabled={busy} onChange={setLineText}/>}
 </>;
 return <><dialog ref={dialog} className="monthly-detail invoice-review" aria-labelledby="invoice-review-title" onCancel={e=>{e.preventDefault();close();}}>
  <div className="toolbar"><h2 id="invoice-review-title">{staffDisplayName(task.name)} · {task.month.slice(0,7)}</h2></div>
  <fieldset className="invoice-review-content" disabled={busy}><DeliveryInvoices staff={staff} onNavigationChange={ignoreInvoiceNavigation} review={{staffId:task.staff_id,month:task.month.slice(0,7),receiptVersion:task.receipts?.version??null,onStateChange:updateDocuments,onSaved,afterToolbar,afterNote,toolbarActions:<>{!approved&&<button type="button" className="btn primary" disabled={pending||busy||documents.busy||documents.dirty||!documents.ready||!invoice||invoice.total<=0||!!lineText.invalid} onClick={()=>ask('請求書の承認',approve,'承認すると経費の外注費に追加し、この請求書の担当者に公式LINEで通知します。'+(lineText.edited!==null?'公式LINEのカードで変えた文も一緒に送ります。':'作業が止まっている品物の一覧（0件の区分も含む）も一緒に送ります。'))}>{busy?'承認中…':'承認'}</button>}<button type="button" className="btn" disabled={busy||documents.busy} onClick={close}>閉じる</button></>}}/></fieldset>
 </dialog>{confirmation}</>;
}

export default function InvoiceTasks({onApproved,staff}:{onApproved:()=>void;staff:Staff}){
 const notice=adminTaskNotice();const noticeHandled=useRef(false);
 const [rows,setRows]=useState<Task[]>([]);const [selected,setSelected]=useState<Task|null>(null);
 const [error,setError]=useState('');const [message,setMessage]=useState('');const [loading,setLoading]=useState(true);const [revision,setRevision]=useState(0);
 const [photoRevision,setPhotoRevision]=useState(0);
 // 2026-12-04 照合が配送費の名前を直したら、開いている請求書を開き直す（明細の版が変わるため）。
 const [reviewKey,setReviewKey]=useState(0);
 useEffect(()=>{
  let active=true;let fetching=false;
  const refresh=async()=>{if(fetching)return;fetching=true;try{const data=await fetchTasks();if(active){setRows(data);setError('');}}catch(e){if(active)setError(messageOf(e));}finally{fetching=false;if(active)setLoading(false);}};
  void refresh();const timer=window.setInterval(()=>{if(document.visibilityState==='visible')void refresh();},300000);
  return()=>{active=false;window.clearInterval(timer);};
 },[revision]);
 useEffect(()=>{
  if(loading||noticeHandled.current||!notice||!['invoice','receipts'].includes(notice.kind))return;
  noticeHandled.current=true;
  const target=rows.find(row=>row.staff_id===notice.invoiceStaffId&&row.month===notice.billingMonth);
  if(target)setSelected(target);
  else setMessage('通知の書類確認タスクは現在確認できません。');
 },[loading,rows]);
 const filtered=rows.filter(row=>!approval(row.invoice));
 return <section className="card invoice-tasks" aria-label="やること">
 {error&&<div className="error" role="alert">{error}<button className="btn" onClick={()=>setRevision(n=>n+1)}>再読み込み</button></div>}{message&&<p className="ok" role="status">{message}</p>}
 {loading?<p>読み込み中…</p>:<ul className="invoice-task-rows">{staff.role==='admin'&&<><BuyerMessageTasks/><AmazonRemovalTasks/></>}{filtered.map(row=><li key={row.id} className="admin-task-card admin-simple-task admin-invoice-task"><div className="task-action-details"><strong>{row.invoice?'請求書':'領収書'}</strong><span>【{staffDisplayName(row.name)}】</span><span>【{row.month.slice(0,7)}】</span><small>{row.invoice?yen(row.invoice.total):'領収書のみ'}</small>{staff.role==='admin'&&<ReceiptAiBadge staffId={row.staff_id} month={row.month.slice(0,7)} revision={row.updated} onRenamed={()=>setRevision(n=>n+1)}/>}</div><button type="button" className="btn" onClick={()=>setSelected(row)}>確認</button></li>)}<PhotoReviewTasks mode="photos" onReviewed={()=>setPhotoRevision(value=>value+1)}/>{staff.role==='admin'&&<PackingPhotoTasks/>}<MalfunctionTasks staff={staff} /><ShippingReminderTasks kind="inspection"/><PhotoReviewTasks mode="listing" refreshRevision={photoRevision}/><ShippingReminderTasks /><SpareShippingTasks staff={staff} management />{staff.role==='admin'&&<ReceiptEvaluationTasks spareOnly/>}</ul>}
 {selected&&<InvoiceReview key={selected.id+'|'+reviewKey} task={selected} staff={staff} onClose={()=>setSelected(null)} onSaved={()=>setRevision(n=>n+1)} onRenamed={()=>{setReviewKey(n=>n+1);setRevision(n=>n+1);}} onApproved={lineNotice=>{setSelected(null);setRevision(n=>n+1);setMessage('承認し、経費の外注費に追加しました。'+lineNotice);onApproved();}}/>}
 </section>;
}

export function AdminPackedSummary(){
 const [people,setPeople]=useState<Person[]>([]);const [staffId,setStaffId]=useState('');const [error,setError]=useState('');
 useEffect(()=>{let active=true;void(async()=>{
  const {data,error}=await getSupabase().from('staff').select('id,code,name,display_name,role,roster_order,assignable,inventory_purchaser').eq('is_active',true).order('code');if(error)throw error;
  if(active){const rows=deliveryStaffOptions(data).map(p=>({staff_id:p.id,details:{issuer_name:staffDisplayName(p)}}));setPeople(rows);setStaffId(rows[0]?.staff_id??'');}
 })().catch(e=>{if(active)setError(messageOf(e));});return()=>{active=false;};},[]);
 return <section className="card" style={{marginTop:16}}><h3>担当者別の納品実績</h3>{error&&<p className="error">{error}</p>}<label>担当者 <select value={staffId} onChange={e=>setStaffId(e.target.value)}>{people.map(p=><option key={p.staff_id} value={p.staff_id}>{staffDisplayName(p.details.issuer_name)}</option>)}</select></label>{staffId&&<PackedSummary staffId={staffId}/>}</section>;
}
