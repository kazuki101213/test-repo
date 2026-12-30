// 2026-12-30 ユーザー指示（通話「作って。」）：Yahoo!かんたん決済の「支払い一覧」から、ヤフオクとYahoo!フリマの仕入れの
// 「支払ったカード」と「金額」を自動で読む。
// ・1時間おきに、今月（月初の3日間は先月も）の支払い一覧を読み、まだ記録していない決済だけ「明細」を読む。
// ・読むだけ。タブは開かず、ボタン（受取連絡など）は押さない。GET で画面のHTMLを読むだけ。
// ・読んだ値は管理アプリの控え（yahoo_aucpay_payments）に残す。登録済みの商品の金額・カードは書き換えない
//   （書き換えてよいかは未確認のため）。支払い方法の控えがまだ無い商品にだけ、今ある仕組みで控えを足す。
// ・ログインが切れていたら止めて、ログイン切れの通知（SNS通知）に乗せる。入り直しはユーザーがする。
export const AUCPAY_CHECK_MS=58*60000;
const GAP_MS=4000,PAUSE_MS=6*3600000,MAX_DETAILS=20,MAX_PAGES=6;
const BASE='https://aucpay.yahoo.co.jp/detail-front/';
const ID=/^[a-z]?[0-9]{6,12}$/,SETTLE=/^[0-9]{8,20}$/;
const pad=n=>String(n).padStart(2,'0');
const text=html=>String(html??'').replace(/<br\s*\/?>/gi,' ').replace(/<[^>]*>/g,' ').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim();
const yen=value=>{const m=String(value??'').match(/^(-?[0-9][0-9,]*)円$/);return m?Number(m[1].replace(/,/g,'')):null;};

/** 日本時間の年月（'202612'）。back で何か月前か。 */
export function jstMonth(now=Date.now(),back=0){
 const d=new Date(now+9*3600000);const t=d.getUTCFullYear()*12+d.getUTCMonth()-back;
 return String(Math.floor(t/12))+pad(t%12+1);
}
/** 支払い一覧のHTMLから {rows:[{settleId,itemId,bundled}],next}。一覧の画面でなければ null。 */
export function readList(html,page=1){
 const s=String(html??'');
 if(!/<title>[^<]*支払い一覧/.test(s))return null;
 const rows=[];
 for(const tr of s.match(/<tr[\s>][\s\S]*?<\/tr>/g)||[]){
  const settle=tr.match(/PaymentDetailItem\?[^"']*?_settle_id=([0-9]+)/),item=tr.match(/商品ID：\s*([a-z]?[0-9]{6,12})(（まとめ買い）)?/);
  if(settle&&item&&SETTLE.test(settle[1]))rows.push({settleId:settle[1],itemId:item[1],bundled:!!item[2]});
 }
 // 次のページへの道は「?_page=2&amp;_menu=1&amp;_indication=202612」のように、ページ名を省いた形で書かれている
 const next=new RegExp('href="(?![^"]*PaymentDetailItem)[^"]*[?&;]_page='+(page+1)+'(?![0-9])').test(s);
 return {rows,next};
}
/** 支払い明細のHTMLから控えの1行。ヤフオクとYahoo!フリマ以外は {skip:true}、読めない・別の決済は null。 */
export function readDetail(html,settleId){
 const s=String(html??'');
 if(!/<title>[^<]*支払い明細/.test(s))return null;
 const methodAt=s.indexOf('支払い方法</h2>');
 const pairs=[];
 for(const m of s.slice(0,methodAt<0?s.length:methodAt).matchAll(/<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/g))
  pairs.push([text(m[1]),text(m[2].replace(/<button[\s\S]*?<\/button>/g,''))]);
 const get=key=>pairs.find(([k])=>k===key)?.[1]??null;
 const marketplace=get('落札：')==='Yahoo!オークション'?'ヤフオク':get('購入：')==='Yahoo!フリマ'?'ヤフフリ':null;
 const item=String(get('商品ID：')||'').match(/^([a-z]?[0-9]{6,12})(（まとめ買い）)?$/);
 const handled=String(get('取扱日：')||'').match(/^(\d{4})\/(\d{1,2})\/(\d{1,2}) (\d{1,2}):(\d{2})$/);
 const total=yen(get('支払金額合計：'));
 if(get('決済ID：')!==settleId)return null;
 if(!marketplace)return {skip:true}; // ストア・Yahoo!ショッピングなど
 if(!item||!handled||total===null)return null;
 const [y,mo,d,h,mi]=handled.slice(1).map(Number);
 const handledAt=`${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:00+09:00`;
 if(!Number.isFinite(Date.parse(handledAt))||new Date(Date.parse(handledAt)+9*3600000).getUTCDate()!==d)return null;
 // 支払い方法：見出しのすぐ下の1組（例「クレジットカード」「American Express 下4けた 1234 一括払い」・「PayPayクレジット」）
 if(methodAt<0)return null;
 const pm=s.slice(methodAt).match(/<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/);if(!pm)return null;
 const kind=text(pm[1]),detail=text(pm[2]);if(!kind)return null;
 const card=detail.match(/^(.{1,40}?)\s*下4けた\s*([0-9]{4})(?![0-9])/);
 let method='other',cardBrand=null,cardLast4=null,label=kind;
 if(card){method='card';cardBrand=card[1].trim();cardLast4=card[2];label=`${kind} ${cardBrand} 下4桁${cardLast4}`;}
 else if(/残高/.test(kind))method='balance';
 // クーポンを使った明細は、開閉する欄に「クーポン利用：」「-1,500円」と出る（使っていない明細は dt/dd で 0円）
 const coupon=get('クーポン利用：')??(s.slice(0,methodAt).match(/クーポン利用：<\/span>\s*<span[^>]*>\s*(-?[0-9,]+円)/)||[])[1]??null;
 const quantity=String(get('落札数量：')||'').match(/^([0-9]{1,3})個$/);
 return {settle_id:settleId,marketplace,item_id:item[1],bundled:!!item[2],quantity:quantity?Number(quantity[1]):null,handled_at:handledAt,
  item_amount:yen(get('落札金額：')??get('落札合計金額：')??get('販売価格：')),shipping_amount:yen(get('送料：')),
  coupon_amount:yen(coupon)===null?null:Math.abs(yen(coupon)),fee_amount:yen(get('手数料：')),total_amount:total,
  method,card_brand:cardBrand,card_last4:cardLast4,method_label:label.slice(0,80),status:(get('状態：')||'').slice(0,40)||null};
}

class Stop extends Error{constructor(message,{pause=false,login=false}={}){super(message);this.pause=pause;this.login=login;}}
function reader({fetchPage,sleep}){
 let first=true;
 return async url=>{
  if(!first)await sleep(GAP_MS);first=false;
  const response=await fetchPage(url,{credentials:'include',cache:'no-store',signal:AbortSignal.timeout(20000)}).catch(()=>null);
  // ログインが切れていると、許可の無いログイン画面へ移されて読み込み自体が失敗する
  if(!response)throw new Stop('かんたん決済の画面を開けません（通信の失敗）');
  if(response.url&&new URL(response.url).origin!==new URL(url).origin)throw new Stop('ヤフオクのログイン切れ（かんたん決済の再認証）',{login:true});
  if([401,403,429,503].includes(response.status))throw new Stop('かんたん決済に読み取りを断られました（HTTP '+response.status+'）',{pause:true});
  if(!response.ok)throw new Stop('かんたん決済の画面を読めません（HTTP '+response.status+'）');
  const charset=(String(response.headers?.get?.('content-type')||'').match(/charset=([\w-]+)/i)||[])[1]||'euc-jp';
  const html=new TextDecoder(charset).decode(await response.arrayBuffer());
  if(/name=["']?passwd|login\.yahoo\.co\.jp\/config\/login/i.test(html))throw new Stop('ヤフオクのログイン切れ（かんたん決済の再認証）',{login:true});
  return html;
 };
}

let running=false;
/** 5分おきの見回りから呼ぶ。1時間たっていなければ何もしない。 */
export async function runYahooAucpay({accounts,rpc,storage,log=async()=>{},fetchPage=(...args)=>fetch(...args),sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),now=Date.now}){
 const enabled=(accounts||[]).filter(a=>a.enabled);
 const account=enabled.find(a=>a.site==='auctions')||enabled.find(a=>a.site==='flea');
 if(running||!account)return null;
 running=true;
 try{
  const {yahooAucpay:last={}}=await storage.get('yahooAucpay');
  if(now()-(last.startedAt||0)<AUCPAY_CHECK_MS&&now()>=(last.startedAt||0)||now()<(last.pausedUntil||0))return null;
  const status={startedAt:now(),listed:0,recorded:0,unreadable:0,error:null,skipped:Array.isArray(last.skipped)?last.skipped.slice(-300):[],
   failures:Object.fromEntries(Object.entries(last.failures||{}).slice(-100))};
  const save=()=>storage.set({yahooAucpay:status});
  await save(); // 途中で止まっても、すぐにはやり直さない
  const read=reader({fetchPage,sleep});
  // 2026-12-30 ユーザー指示「ログイン切れたら止まんないで、次の商品に進んじゃって」「ログイン確認できなかっただけで止まるのは本当やめてね」：
  // ログイン切れ・読めない画面・1件の記録の失敗では止めず、次のページ・次の明細へ進む。ログイン切れは通知だけ出す（1回に1回まで）。
  // 止めるのは、Yahoo!に読み取りを断られた時（429など）だけ。続けると余計に断られるため、6時間休む。
  // 通信の失敗・サーバーのエラー（ログイン切れ以外）が3回続いたら、この回は打ち切って次の1時間に回す（読み直しを増やさない）
  let loginWarned=false,outage=0;
  const trouble=async error=>{
   if(!(error instanceof Stop))throw error;
   status.error=error.message;
   if(!error.login&&!error.pause&&++outage>=3)return true;
   if(error.pause){status.pausedUntil=now()+PAUSE_MS;await log('info','かんたん決済の支払い明細を休みます：'+error.message,{account:account.label});return true;}
   if(error.login&&!loginWarned){loginWarned=true;await log('warn','かんたん決済の支払い明細：'+error.message+'（飛ばして次へ進みます）',{account:account.label});}
   return false;
  };
  run:{
   const months=[jstMonth(now())];if(new Date(now()+9*3600000).getUTCDate()<=3)months.push(jstMonth(now(),1));
   const todo=[];
   for(const month of months){
    for(let page=1;page<=MAX_PAGES;page++){
     let list=null;
     try{
      list=readList(await read(`${BASE}PaymentDetailList?_indication=${month}&_menu=1&_page=${page}`),page);
      if(!list)throw new Stop('支払い一覧を読めません（ログイン切れか再認証の画面かもしれません）',{login:true});
     }catch(error){if(await trouble(error))break run;break;} // この月は飛ばして次の月へ
     outage=0;
     status.listed+=list.rows.length;
     const ids=list.rows.map(row=>row.settleId);
     const known=new Set(ids.length?(await rpc('yahoo_aucpay_known',{p_settle_ids:ids}))||[]:[]);
     const fresh=list.rows.filter(row=>!known.has(row.settleId)&&!status.skipped.includes(row.settleId));
     todo.push(...fresh.map(row=>({...row,month})));
     // 1回に読む明細は20件までなので、前の回の読み残しがあっても届くように、ページは最後まで見る（1か月せいぜい2〜3ページ）
     if(!list.next)break;
    }
   }
   for(const row of todo.slice(0,MAX_DETAILS)){
    let detail;
    try{detail=readDetail(await read(`${BASE}PaymentDetailItem?_settle_id=${row.settleId}&_menu=1&_indication=${row.month}&_page=1`),row.settleId);}
    catch(error){if(await trouble(error))break run;continue;} // 飛ばして次の明細へ
    outage=0;
    if(detail?.skip){status.skipped.push(row.settleId);continue;} // この形でない明細は次から読まない
    // 一覧の商品と明細の商品が違う・読めない・控えに送れない明細は使わない。3回続けばその決済は次から読まない（後ろの決済をふさがない）
    const failed=()=>{status.failures[row.settleId]=(status.failures[row.settleId]||0)+1;
     if(status.failures[row.settleId]>=3){status.skipped.push(row.settleId);delete status.failures[row.settleId];}};
    if(!detail||detail.item_id!==row.itemId||detail.bundled!==row.bundled){status.unreadable++;failed();continue;}
    try{await rpc('yahoo_aucpay_record',{p:{...detail,account_label:account.label}});status.recorded++;delete status.failures[row.settleId];}
    catch(error){failed();status.error='控えに送れない明細があります：'+String(error?.message||error).slice(0,80);await log('info',status.error);}
   }
  }
  if(status.unreadable&&!status.error)status.error=`読めない明細が${status.unreadable}件あります`;
  if(status.recorded)await log('info',`かんたん決済の支払い明細を${status.recorded}件読みました`);
  await save();return status;
 }finally{running=false;}
}
