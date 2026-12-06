import { useEffect, useState } from 'react';
import { getSupabase } from '@bussan/shared';

// 2026-12-04 ユーザー指示：請求書を承認したときの公式LINEに、その担当者の手元で作業が止まっている品物
// （検品中・商品登録前・Amazon返送依頼は3日以上、受取前は5日以上）の一覧を一緒に送る。
// 承認ボタンを押したときだけ送る。押す前に、送る内容をここで見せる。
// 2026-12-06 ユーザー指示：見出しを「公式LINE」にして、ほかの項目と同じカードで出す。中身は最初から出す。
// 送る文はここで変えられる。変えたときだけ、承認の直前にその文を控えに置いて送る（変えていなければ承認した時点の一覧）。

export const LINE_TEXT_MAX = 4800;
/** edited: 変えた文（変えていなければ null）。invalid: 空や長すぎで承認できないときの理由。 */
export interface LineTextState { edited: string | null; invalid: string | null }

export default function StalledItemsPreview({staffId,disabled,onChange}:{staffId:string;disabled?:boolean;onChange?:(state:LineTextState)=>void}) {
 const [text,setText]=useState<string|null|undefined>(undefined);
 const [failed,setFailed]=useState(false);
 const [draft,setDraft]=useState<string|null>(null);
 useEffect(()=>{
  let live=true;
  getSupabase().rpc('invoice_stalled_items_preview',{p_staff:staffId}).then(({data,error})=>{
   if(!live)return;
   if(error){setFailed(true);return;}
   setText(typeof data==='string'&&data.trim()?data:null);
  },()=>{if(live)setFailed(true);});
  return()=>{live=false;};
 },[staffId]);
 const edited=draft!==null&&draft!==(text??'')?draft:null;
 const invalid=edited===null?null:!edited.trim()?'公式LINEの文が空です。':edited.length>LINE_TEXT_MAX?`公式LINEの文は${LINE_TEXT_MAX.toLocaleString('ja-JP')}字までです。`:null;
 useEffect(()=>{onChange?.({edited,invalid});},[edited,invalid]);
 const body=failed?<p className="muted">作業が止まっている品物の一覧を読み込めませんでした（承認のLINEには、承認した時点の一覧が付きます）。</p>
  :text===undefined?<p className="muted">作業が止まっている品物を調べています…</p>
  :<>
   <textarea aria-label="公式LINEで送る文" value={draft??text??''} maxLength={LINE_TEXT_MAX+200} disabled={disabled} rows={Math.min(30,Math.max(6,(draft??text??'').split('\n').length+1))} onChange={e=>setDraft(e.target.value)}/>
   <div className="stalled-items-preview-foot">
    <small className={invalid?'error':'muted'}>{invalid??(edited!==null?'変えた文で送ります。':'この文を送ります。直すと、直した文で送ります。')}（{(draft??text??'').length.toLocaleString('ja-JP')}／{LINE_TEXT_MAX.toLocaleString('ja-JP')}字）</small>
    {edited!==null&&<button type="button" className="btn ghost" disabled={disabled} onClick={()=>setDraft(null)}>元の文に戻す</button>}
   </div>
  </>;
 return <section className="stalled-items-preview no-print" aria-label="公式LINE">
  <h3>公式LINE</h3>
  {body}
 </section>;
}
