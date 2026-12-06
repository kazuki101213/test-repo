import { useEffect, useRef, useState } from 'react';
import { getSupabase, yen } from '@bussan/shared';

// 2026-12-03 ユーザー指示：請求書の領収書写真をGeminiで読み、金額と送料（着払い・クリックポスト）を自動で照合して承認画面に出す。
// 承認は自動でしない。ここは結果を見せるだけ。
export interface ReceiptAiResult { id:string; status:'ok'|'warn'|'checking'|'error'; reasons:string[]; notes:string[]; summary:string; amount:number|null; date:string; entry:{spent_on:string|null; description:string; amount:number|null} }
export interface InvoiceCheck { status:'ok'|'warn'; reasons:string[]; notes:string[]; count?:number }
const label={ok:'✅ 一致',warn:'⚠️ 要確認',checking:'読み取り中…',error:'⚠️ 読み取れず'} as const;
const messageOf=(e:unknown)=>e instanceof Error?e.message:(e as {message?:string})?.message??'照合できませんでした。';

// 照合の呼び出しは、承認画面とやることの行で同じものを使う（同じ写真は関数側で1回だけ読む）。
// 2026-12-04 配送費の名前を照合が直したら（renamed>0）、onRenamed で呼び出し元に知らせて、請求書を読み直してもらう。
export function useReceiptAi(staffId:string,month:string,revision:string|number=0,onRenamed?:()=>void){
 const renamedRef=useRef(onRenamed);renamedRef.current=onRenamed;
 const [results,setResults]=useState<ReceiptAiResult[]|null>(null);const [invoice,setInvoice]=useState<InvoiceCheck|null>(null);const [truncated,setTruncated]=useState(false);const [error,setError]=useState('');const [round,setRound]=useState(0);
 useEffect(()=>{
  let active=true;let timer:number|undefined;
  void(async()=>{
   try{
    const {data,error}=await getSupabase().functions.invoke('invoice-receipt-ai-check',{body:{staffId,month}});
    if(error)throw error;
    const rows=Array.isArray(data?.results)?data.results as ReceiptAiResult[]:[];
    if(!active)return;
    setResults(rows);setTruncated(data?.truncated===true);setError('');
    setInvoice(data?.invoice&&typeof data.invoice==='object'&&Array.isArray(data.invoice.reasons)?data.invoice as InvoiceCheck:null);
    if(Number(data?.renamed)>0)renamedRef.current?.();
    // 別の画面で読み取り中のものは、少し待ってから読み直す（最大6回）。
    if(rows.some(row=>row.status==='checking')&&round<6)timer=window.setTimeout(()=>{if(active)setRound(n=>n+1);},5000);
   }catch(e){if(active)setError(messageOf(e));}
  })();
  return()=>{active=false;if(timer)window.clearTimeout(timer);};
 },[staffId,month,revision,round]);
 return {results,truncated,error,invoice,retry:()=>{setError('');setRound(n=>n+1);}};
}

// 「すべて一致」「要確認 2件」などの一言。
// 2026-12-04 ユーザー指示：納品の個数・着払いの送料の請求漏れ（invoice）も要確認の数に入れる。
export function receiptAiSummary(results:ReceiptAiResult[]|null,truncated:boolean,error:string,invoice:InvoiceCheck|null=null){
 if(error)return '照合できませんでした';
 if(results===null)return '読み取り中…';
 const invoiceWarned=invoice?.status==='warn'?(typeof invoice.count==='number'&&invoice.count>0?invoice.count:invoice.reasons.length):0;  // 問題のある品物の数
 // 2026-12-04 ユーザー指示：立替（領収書）がない請求書は照合するものがないので ✅（石川さんの作業日だけの請求書など）
 if(!results.length)return invoiceWarned?`要確認 ${invoiceWarned}件`:'領収書なし';
 const warned=results.filter(row=>row.status!=='ok'&&row.status!=='checking').length+invoiceWarned;
 if(warned)return `要確認 ${warned}件`;
 if(results.some(row=>row.status==='checking'))return '読み取り中…';
 return truncated?'先頭100件は一致':'すべて一致';
}

// 2026-12-03 ユーザー指示：やることの請求書の行にも、開かなくても照合の結果を出す。
export function ReceiptAiBadge({staffId,month,revision=0,onRenamed}:{staffId:string;month:string;revision?:string|number;onRenamed?:()=>void}){
 const {results,truncated,error,invoice}=useReceiptAi(staffId,month,revision,onRenamed);
 const text=receiptAiSummary(results,truncated,error,invoice);
 const tone=text==='すべて一致'||text==='領収書なし'?'ok':text==='読み取り中…'?'wait':'warn';
 return <small className={`receipt-ai-badge receipt-ai-badge-${tone}`}>{tone==='ok'?'✅ ':tone==='warn'?'⚠️ ':''}自動照合：{text}</small>;
}

export default function ReceiptAiCheck({staffId,month,revision=0,onRenamed}:{staffId:string;month:string;revision?:string|number;onRenamed?:()=>void}){
 const {results,truncated,error,invoice,retry}=useReceiptAi(staffId,month,revision,onRenamed);
 if(!error&&results&&!results.length&&!invoice)return null;
 return <section className="receipt-ai-check no-print" aria-label="領収書の自動照合">
  <h3>領収書の自動照合 <small>{error?'':receiptAiSummary(results,truncated,error,invoice)}</small></h3>
  {error&&<p className="error" role="alert">{error}<button type="button" className="btn" onClick={retry}>再読み込み</button></p>}
  {truncated&&<p className="error">領収書が100件を超えています。101件目からは自動で照合していません。</p>}
  {!error&&<ul>{invoice&&<li className={`receipt-ai-${invoice.status}`}>
   <strong>{invoice.status==='ok'?'✅ 一致':'⚠️ 要確認'}</strong>
   <span>納品</span><span>納品の個数・着払いの送料・二重の領収書</span><span></span>
   <small>{[...invoice.reasons,...invoice.notes].join('／')}</small>
  </li>}{(results??[]).map(row=>{const line=row.entry;return <li key={row.id} className={`receipt-ai-${row.status}`}>
   <strong>{label[row.status]}</strong>
   <span>{(line.spent_on??'').slice(5).replace('-','/')}</span>
   <span>{line.description||'（内容なし）'}</span>
   <span>{line.amount==null?'':yen(line.amount)}</span>
   {(row.reasons.length>0||row.notes.length>0||row.summary)&&<small>{[...row.reasons,...row.notes,row.summary&&`写真：${row.summary}`].filter(Boolean).join('／')}</small>}
  </li>;})}</ul>}
 </section>;
}
