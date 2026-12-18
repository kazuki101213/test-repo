/**
 * 2026-12-18 ユーザー指示：説明文を作るとき、仕入担当者からのコメントも見る。
 * コメントから作った文（listing-memo-notes）を説明文に入れる。
 * ・メルカリ：「1枚目に写っているもののみです。」の前（無ければ「AI生成による検索用」の前、それも無ければ最後）
 * ・ヤフオク：「素人保管ですので」の前（無ければ「AI生成による検索用」の前、それも無ければ最後）
 * ・Amazon：「《商品状態》」の次の行に「●〜」で（無ければ最後）
 * 同じ文がもう入っていれば足さない。コメントを書き直したときは、前のコメントから作った文（previous）を外す。
 */
export type MemoTarget='amazon'|'mercari'|'yahoo-auction';
const MARKER='AI生成による検索用';
const plain=(line:string)=>line.replace(/^[\s●・]+/,'').replace(/\s+/g,'').trim();

export function hasMemoNotes(body:string,lines:string[]):boolean{
 const present=new Set(body.split(/\r?\n/).map(plain));
 return lines.every(line=>present.has(plain(line)));
}

export function insertMemoNotes(body:string,target:MemoTarget,lines:string[],previous:string[]=[]):string{
 const wanted=new Set(lines.map(plain));
 const stale=new Set(previous.map(plain).filter(line=>line&&!wanted.has(line)));
 let rows=body.split(/\r?\n/);
 if(stale.size){
  const kept:string[]=[];
  for(let i=0;i<rows.length;i++){
   if(!stale.has(plain(rows[i]!)))kept.push(rows[i]!);
   // メルカリは文のあとに空行を入れているので、外した文の空行も1つ外す
   else if(target==='mercari'&&rows[i+1]?.trim()===''&&(kept.length===0||kept[kept.length-1]!.trim()===''))i++;
  }
  rows=kept;
 }
 const present=new Set(rows.map(plain));
 const missing=lines.filter(line=>line.trim()&&!present.has(plain(line)));
 if(!missing.length)return rows.join('\n');
 if(target==='amazon'){
  const add=missing.map(line=>`●${line.replace(/^[●\s]+/,'')}`);
  const at=rows.findIndex(row=>row.trim()==='《商品状態》'||row.trim().startsWith('《商品状態》'));
  if(at>=0){rows.splice(at+1,0,...add);return rows.join('\n');}
  while(rows.length&&!rows[rows.length-1]!.trim())rows.pop();
  return [...rows,...add].join('\n');
 }
 const before=target==='mercari'?/^1枚目に写っているもののみです。/:/^素人保管ですので/;
 let at=rows.findIndex(row=>before.test(row.trim()));
 if(at<0)at=rows.findIndex(row=>row.trim()===MARKER);
 if(at<0){
  while(rows.length&&!rows[rows.length-1]!.trim())rows.pop();
  return [...rows,...(target==='mercari'&&rows.length?['']:[]),...missing].join('\n');
 }
 const add=target==='mercari'?[...missing,'']:missing;
 rows.splice(at,0,...add);
 return rows.join('\n');
}
