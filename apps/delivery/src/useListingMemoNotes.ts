import { useEffect, useRef, useState } from 'react';
import { generateListingMemoNotes } from './api';
import { hasMemoNotes, insertMemoNotes, notesForBody, type MemoTarget } from './listingMemoNotes';

/**
 * 2026-12-18 ユーザー指示：説明文を作るとき、仕入担当者からのコメントも見る。
 * 2026-12-20 ユーザー指示：動作不良の報告・納品担当者のコメント・報告の写真も読む（source は、どれかが変わったら読み直すための目印）。
 * コメントや報告がある商品は、説明文の画面を開くとコメントを読み取り（同じコメントはサーバーの結果を使い回す）、
 * 説明文に入っていなければ自動で入れる。入れたあとに納品担当者が消したら、もう自動では入れない
 * （「選択内容から再生成」か「コメントを反映」を押したときだけ入れ直す）。
 */
type Input={ itemId:string; target:MemoTarget; category:string; source:string; body:string; disabled:boolean; apply:(body:string)=>void };
type Result={lines:string[];previous:string[];photosUnread?:boolean};
const pending=new Map<string,Promise<Result>>();
export function useListingMemoNotes(input:Input){
 const [result,setResult]=useState<Result|null>(null);
 const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[force,setForce]=useState(0);
 const appliedTo=useRef<string|null>(null),stopped=useRef(false);
 const source=input.source.trim();
 const key=JSON.stringify([input.itemId,input.category,source]);
 useEffect(()=>{
  setResult(null);setMessage('');appliedTo.current=null;stopped.current=false;
  if(!source)return;
  let active=true;
  let request=pending.get(key);
  if(!request){
   request=generateListingMemoNotes({itemId:input.itemId,category:input.category});
   pending.set(key,request);
   void request.catch(()=>{if(pending.get(key)===request)pending.delete(key);});
  }
  setBusy(true);
  // 写真を読めなかった結果は使い回さない（次に開いたとき読み直す）
  request.then(value=>{if(value.photosUnread&&pending.get(key)===request)pending.delete(key);if(active){setResult(value);if(value.photosUnread)setMessage('報告の写真を読み込めませんでした。文章だけを読みました。');}})
   .catch(error=>{if(active)setMessage(error instanceof Error?error.message:'コメントを読み取れませんでした。');})
   .finally(()=>{if(active)setBusy(false);});
  return()=>{active=false;};
 },[key]);
 useEffect(()=>{appliedTo.current=null;stopped.current=false;},[input.target]);
 useEffect(()=>{
  if(!result||input.disabled||!input.body.trim()||(!result.lines.length&&!result.previous.length))return;
  const lines=notesForBody(input.body,result.lines);
  const has=hasMemoNotes(input.body,lines);
  // 入れたあとに文が消えていたら、納品担当者が消したとみて自動では入れ直さない
  if(appliedTo.current!==null&&input.body!==appliedTo.current&&!has)stopped.current=true;
  if(stopped.current)return;
  const next=insertMemoNotes(input.body,input.target,lines,result.previous);
  if(next===input.body)return;
  if(next.length>(input.target==='amazon'?10000:5000)){setMessage('文字数の上限を超えるため、コメントの内容を説明文に入れられません。');return;}
  appliedTo.current=next;
  input.apply(next);
  if(lines.length)setMessage('コメント・動作不良の報告から説明文に入れました。実物と合っているか確かめてください：'+lines.join('')+(result.photosUnread?'（報告の写真は読み込めませんでした）':''));
 },[result,input.body,input.disabled,input.target,force]);
 return {
  busy,message,lines:result?.lines??[],
  /** 「選択内容から再生成」のあと：新しい説明文に入れ直す */
  reset(){appliedTo.current=null;stopped.current=false;},
  /** 「コメントを反映」：消していても入れ直す */
  applyNow(){appliedTo.current=null;stopped.current=false;setForce(n=>n+1);},
 };
}
