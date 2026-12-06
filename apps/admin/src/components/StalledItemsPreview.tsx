import { useEffect, useState } from 'react';
import { getSupabase } from '@bussan/shared';

// 2026-12-04 ユーザー指示：請求書を承認したときの公式LINEに、その担当者の手元で作業が止まっている品物
// （検品中・商品登録前・Amazon返送依頼は3日以上、受取前は5日以上）の一覧を一緒に送る。
// 承認ボタンを押したときだけ送る。押す前に、送る内容をここで見せる。
export default function StalledItemsPreview({staffId}:{staffId:string}) {
 const [text,setText]=useState<string|null|undefined>(undefined);
 const [failed,setFailed]=useState(false);
 useEffect(()=>{
  let live=true;
  getSupabase().rpc('invoice_stalled_items_preview',{p_staff:staffId}).then(({data,error})=>{
   if(!live)return;
   if(error){setFailed(true);return;}
   setText(typeof data==='string'&&data.trim()?data:null);
  },()=>{if(live)setFailed(true);});
  return()=>{live=false;};
 },[staffId]);
 // 2026-12-06 ユーザー指示：見出しを「公式LINE」にして、ほかの項目と同じカードで出す。「内容を見る」を押さなくても中身を出す。
 const body=failed?<p className="muted">作業が止まっている品物の一覧を読み込めませんでした（承認のLINEには、承認した時点の一覧が付きます）。</p>
  :text===undefined?<p className="muted">作業が止まっている品物を調べています…</p>
  :text===null?<p className="muted">作業が止まっている品物はありません。承認のLINEだけを送ります。</p>
  :<pre>{text}</pre>;
 return <section className="stalled-items-preview no-print" aria-label="公式LINE">
  <h3>公式LINE</h3>
  {body}
 </section>;
}
