import { useEffect, useState } from 'react';
import { getSupabase, yen } from '@bussan/shared';

// 2026-12-03 ユーザー指示：請求書の領収書写真をGeminiで読み、金額と送料（着払い・クリックポスト）を自動で照合して承認画面に出す。
// 承認は自動でしない。ここは結果を見せるだけ。
export interface ReceiptAiResult { id:string; status:'ok'|'warn'|'checking'|'error'; reasons:string[]; notes:string[]; summary:string; amount:number|null; date:string; entry:{spent_on:string|null; description:string; amount:number|null} }
const label={ok:'✅ 一致',warn:'⚠️ 要確認',checking:'読み取り中…',error:'⚠️ 読み取れず'} as const;
const messageOf=(e:unknown)=>e instanceof Error?e.message:(e as {message?:string})?.message??'照合できませんでした。';

export default function ReceiptAiCheck({staffId,month,revision=0}:{staffId:string;month:string;revision?:string|number}){
 const [results,setResults]=useState<ReceiptAiResult[]|null>(null);const [truncated,setTruncated]=useState(false);const [error,setError]=useState('');const [round,setRound]=useState(0);
 useEffect(()=>{
  let active=true;let timer:number|undefined;
  void(async()=>{
   try{
    const {data,error}=await getSupabase().functions.invoke('invoice-receipt-ai-check',{body:{staffId,month}});
    if(error)throw error;
    const rows=Array.isArray(data?.results)?data.results as ReceiptAiResult[]:[];
    if(!active)return;
    setResults(rows);setTruncated(data?.truncated===true);setError('');
    // 別の画面で読み取り中のものは、少し待ってから読み直す（最大6回）。
    if(rows.some(row=>row.status==='checking')&&round<6)timer=window.setTimeout(()=>{if(active)setRound(n=>n+1);},5000);
   }catch(e){if(active)setError(messageOf(e));}
  })();
  return()=>{active=false;if(timer)window.clearTimeout(timer);};
 },[staffId,month,revision,round]);
 if(!error&&results&&!results.length)return null;
 const warned=(results??[]).filter(row=>row.status!=='ok'&&row.status!=='checking').length;
 return <section className="receipt-ai-check no-print" aria-label="領収書の自動照合">
  <h3>領収書の自動照合 <small>{error?'':results===null?'読み取り中…':warned?`要確認 ${warned}件`:results.some(row=>row.status==='checking')?'読み取り中…':truncated?'先頭100件は一致':'すべて一致'}</small></h3>
  {error&&<p className="error" role="alert">{error}<button type="button" className="btn" onClick={()=>{setError('');setRound(n=>n+1);}}>再読み込み</button></p>}
  {truncated&&<p className="error">領収書が100件を超えています。101件目からは自動で照合していません。</p>}
  {!error&&<ul>{(results??[]).map(row=>{const line=row.entry;return <li key={row.id} className={`receipt-ai-${row.status}`}>
   <strong>{label[row.status]}</strong>
   <span>{(line.spent_on??'').slice(5).replace('-','/')}</span>
   <span>{line.description||'（内容なし）'}</span>
   <span>{line.amount==null?'':yen(line.amount)}</span>
   {(row.reasons.length>0||row.notes.length>0||row.summary)&&<small>{[...row.reasons,...row.notes,row.summary&&`写真：${row.summary}`].filter(Boolean).join('／')}</small>}
  </li>;})}</ul>}
 </section>;
}
