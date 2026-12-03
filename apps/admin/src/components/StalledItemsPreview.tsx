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
 if(failed)return <p className="stalled-items-preview muted">作業が止まっている品物の一覧を読み込めませんでした（承認のLINEには、承認した時点の一覧が付きます）。</p>;
 if(text===undefined)return <p className="stalled-items-preview muted">作業が止まっている品物を調べています…</p>;
 if(text===null)return <p className="stalled-items-preview muted">作業が止まっている品物はありません。承認のLINEだけを送ります。</p>;
 const count=[...text.matchAll(/（(\d+)件）/g)].reduce((sum,m)=>sum+Number(m[1]),0);
 return <details className="stalled-items-preview">
  <summary>承認すると、公式LINEで「作業が止まっている品物」{count}件の一覧も一緒に送ります（内容を見る）</summary>
  <pre>{text}</pre>
 </details>;
}
