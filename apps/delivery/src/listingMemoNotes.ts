/**
 * 2026-12-18 ユーザー指示：説明文を作るとき、仕入担当者からのコメントも見る。
 * コメントから作った文（listing-memo-notes）を説明文に入れる。
 * ・メルカリ：「1枚目に写っているもののみです。」の前（無ければ「AI生成による検索用」の前、それも無ければ最後）
 * ・ヤフオク：「素人保管ですので」の前（無ければ「AI生成による検索用」の前、それも無ければ最後）
 * ・Amazon：「《商品状態》」の次の行に「●〜」で（無ければ最後）
 * 2026-12-20：動作不良の報告・納品担当者のコメント・報告の写真から作った文も同じように入れる。動作の不具合を入れるときは、ひな形の「動作は確認済み」を外す。
 * 2026-12-30：一部だけ動く商品は、動く所の文（例：DVDは再生できます。）も同じように入れる。
 * 同じ文がもう入っていれば足さない。コメントを書き直したときは、前のコメントから作った文（previous）を外す。
 */
export type MemoTarget='amazon'|'mercari'|'yahoo-auction';
const MARKER='AI生成による検索用';
const plain=(line:string)=>line.replace(/^[\s●・]+/,'').replace(/\s+/g,'').trim();

/** 動作の不具合の文か（リモコンだけの話は、本体の動作確認の文と食い違わないので含めない）。 */
const DEFECT=/でき(?:て(?:い|おり)?)?ません|出来(?:て(?:い|おり)?)?ません|できない|不可|不良|不具合|エラー|開きません|開かない|(?:反応|読込|読み込み|認識|再生|動作|受信|録画)(?:を)?しません|映りません|動きません|動かない|起動しません|入りません|落ち(?:て|ます|る)|止まり|固まり/;
const isDefect=(line:string)=>DEFECT.test(line)&&!/^[●・\s]*(?:付属の)?リモコン/.test(line);
/** ひな形の「動作は確認済み」の文。不具合の文と食い違うので、不具合を入れるときに外す。 */
const CLAIMS:Record<MemoTarget,RegExp[]>={
 mercari:[/^BD、DVD再生$/,/^地デジ受信(?:、録画)?$/,/^初期化$/,/^上記動作は確認済みです。$/,/^動作は確認済みです。$/,/^今まで問題なく使用出来ておりました。$/],
 amazon:[/^●.*(?:確認\s*】をしております|動作確認済み|動作を確認済み|全く問題ございません)/],
 'yahoo-auction':[],
};
function removeClaims(rows:string[],target:MemoTarget):string[]{
 const kept:string[]=[];
 for(const row of rows){
  const text=row.trim();
  if(CLAIMS[target].some(pattern=>pattern.test(text)))continue;
  kept.push(target==='amazon'?row.replace(/はございますが、動作には問題ございません。/,'がございます。'):row);
 }
 while(kept.length&&!kept[0]!.trim())kept.shift();
 return kept;
}
/** 画面の傷や割れの文を入れるときは、ひな形の「画面に大きな傷は有りません。」を外す。 */
const SCREEN_DAMAGE=/(?:画面|液晶|パネル).*(?:割れ|傷|キズ|欠け|ひび|ヒビ|破損)/;
/** ヤフオクで「リモコンが行方不明」の文があるときは、リモコンの動作の文を入れない（付けないものの話になるため）。 */
export function notesForBody(body:string,lines:string[]):string[]{
 return body.includes('リモコンが行方不明')?lines.filter(line=>!/^(?:付属の)?リモコン/.test(line.trim())):lines;
}

export function hasMemoNotes(body:string,lines:string[]):boolean{
 const present=new Set(body.split(/\r?\n/).map(plain));
 return lines.every(line=>present.has(plain(line)));
}

const missing=(rows:string[],lines:string[])=>{const present=new Set(rows.map(plain));return lines.filter(line=>line.trim()&&!present.has(plain(line)));};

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
 if(missing(rows,lines).some(isDefect))rows=removeClaims(rows,target);
 if(missing(rows,lines).some(line=>SCREEN_DAMAGE.test(line)))rows=rows.filter(row=>row.trim()!=='画面に大きな傷は有りません。');
 const toAdd=missing(rows,lines);
 if(!toAdd.length)return rows.join('\n');
 if(target==='amazon'){
  const add=toAdd.map(line=>`●${line.replace(/^[●\s]+/,'')}`);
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
  return [...rows,...(target==='mercari'&&rows.length?['']:[]),...toAdd].join('\n');
 }
 const add=target==='mercari'?[...toAdd,'']:toAdd;
 rows.splice(at,0,...add);
 return rows.join('\n');
}
