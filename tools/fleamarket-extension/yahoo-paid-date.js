// 2026-12-29 ユーザー指示「1時間おきにやってくださいね」：ヤフオクの支払い日を1時間おきに確かめる。
// スマホで払った分は、パソコンの支払い画面を通らないので支払い日が「—」のまま残っていた。
// 仕入れリストで支払い日が空の商品だけ、取引ナビの履歴「支払い完了の連絡を行いました。」の日時を読み、管理アプリへ送る。
// ・空の商品が無ければ、ヤフオクへは1回もつながない。タブは開かず、ボタンも押さない（読むだけ）。
// ・履歴に支払い完了が無ければ「未払い」として、日付は入れない。
// ・まとめて取引の2件目以降は、代表の商品の履歴を読む。
// ・ストアの商品は取引ナビが別なので、注文の「購入日時」を読む（カード・PayPay は購入と同時に支払う。振込などは入れない）。
export const PAID_CHECK_MS=58*60000; // 5分おきの見回りに乗るので、少し短くして1時間おきになるようにする
const GAP_MS=4000,PAUSE_MS=6*3600000;
const TRADE='https://contact.auctions.yahoo.co.jp',STORE='https://buy.auctions.yahoo.co.jp';
const PAID_ACTION='支払い完了の連絡を行いました。';
const ID=/^[a-z]?[0-9]{6,12}$/;
const pad=n=>String(n).padStart(2,'0');

/** 「12月29日 13時53分」（日本時間・年なし）を日時にする。未来になる月日は前の年と見なす。 */
export function historyTime(label,now=Date.now()){
 const m=String(label??'').trim().match(/^(\d{1,2})月(\d{1,2})日\s*(\d{1,2})時(\d{1,2})分$/);if(!m)return null;
 const [month,day,hour,minute]=m.slice(1).map(Number);if(hour>23||minute>59)return null;
 const year=new Date(now+9*3600000).getUTCFullYear();
 for(const y of [year,year-1]){
  const at=`${y}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:00+09:00`,time=Date.parse(at);
  if(!Number.isFinite(time)||new Date(time+9*3600000).getUTCDate()!==day)continue;
  if(time<=now+10*60000)return at;
 }
 return null;
}
function tradeState(html){
 const m=String(html).match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);if(!m)return null;
 try{return JSON.parse(m[1])?.props?.pageProps?.initialState?.top??null;}catch{return null;}
}
/** 取引ナビのHTMLから：{result:'paid',paidAt}・{result:'unpaid'}・{result:'skipped'}・{result:'bundle',parentId}。その商品の購入者側の画面でなければ null。 */
export function readTrade(itemId,html,now=Date.now()){
 const top=tradeState(html);
 if(top?.auctionId!==itemId||top.type!=='buyer'||!Array.isArray(top.tradeInfo?.tradeHistory))return null;
 const history=top.tradeInfo.tradeHistory;
 if(top.isRefunded===true||history.some(row=>/キャンセル|取り消|返金/.test(row?.action||'')))return {result:'skipped'};
 const paid=history.filter(row=>row?.action===PAID_ACTION).map(row=>historyTime(row.date,now));
 if(paid.length){
  // 日付が読めない・別の日が2つある時は、決めつけない
  if(paid.some(at=>!at)||new Set(paid.map(at=>at.slice(0,10))).size>1)return {result:'skipped'};
  return {result:'paid',paidAt:paid.sort()[0]};
 }
 const bundle=top.bundle;
 if(bundle?.isBundled===true&&bundle.isParent===false&&ID.test(bundle.parentAuctionId||'')&&bundle.parentAuctionId!==itemId){
  const ids=(bundle.bundleableItems?.items||[]).map(item=>item?.auctionId);
  return ids.includes(itemId)&&ids.includes(bundle.parentAuctionId)?{result:'bundle',parentId:bundle.parentAuctionId}:{result:'skipped'};
 }
 return {result:'unpaid'};
}
/** ストアの注文から。 */
export function readStoreOrder(itemId,order,now=Date.now()){
 if(order?.auction_id!==itemId)return null;
 if(Number(order.order_status)===4||order.is_cancel_won===true||!/^(?:クレジットカード|PayPay)/.test(order.pay?.pay_method_name||''))return {result:'skipped'};
 const time=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/.test(order.order_time||'')?Date.parse(order.order_time):NaN;
 return Number.isFinite(time)&&time<=now+10*60000?{result:'paid',paidAt:order.order_time}:{result:'skipped'};
}

class Stop extends Error{constructor(message,pause=false){super(message);this.pause=pause;}}
function reader({fetchPage,sleep,now}){
 let first=true;
 async function get(url,{missing=false}={}){
  if(!first)await sleep(GAP_MS);first=false;
  // ログインが切れていると、許可の無いログイン画面へ移されて読み込み自体が失敗する
  const response=await fetchPage(url,{credentials:'include',cache:'no-store',signal:AbortSignal.timeout(20000)}).catch(()=>null);
  if(!response)throw new Stop('ヤフオクの取引画面を開けません（ログイン切れか通信の失敗）');
  if(response.url&&new URL(response.url).origin!==new URL(url).origin)throw new Stop('ヤフオクのログインが切れています');
  if([401,403,429,503].includes(response.status))throw new Stop('ヤフオクに読み取りを断られました（HTTP '+response.status+'）',true);
  if(missing&&response.status===404)return null;
  if(!response.ok)throw new Stop('ヤフオクの取引画面を読めません（HTTP '+response.status+'）');
  return response;
 }
 const json=async(url,options)=>{const response=await get(url,options);return response?response.json().catch(()=>null):null;};
 const trades=new Map();
 const trade=async id=>{
  if(!trades.has(id))trades.set(id,readTrade(id,await (await get(TRADE+'/trade/top?aid='+encodeURIComponent(id))).text(),now()));
  return trades.get(id);
 };
 async function store(id){
  const auction=await json(STORE+'/rest/v1/auction/'+encodeURIComponent(id),{missing:true});
  if(auction?.auction_id!==id)return null;
  if(!auction.order_id)return {result:'unpaid'}; // まだ購入手続きをしていない
  if(!/^[a-z0-9_-]{1,80}$/i.test(auction.order_id)||!/^[a-z0-9_-]{1,64}$/i.test(auction.seller_id||''))return null;
  return readStoreOrder(id,await json(STORE+'/rest/v1/orders/'+auction.order_id+'?seller_id='+encodeURIComponent(auction.seller_id)),now());
 }
 return async id=>{
  let row=await trade(id);
  if(row?.result==='bundle'){row=await trade(row.parentId);if(!row||row.result==='bundle')return {result:'skipped'};}
  return row||await store(id)||{result:'unreadable'};
 };
}

let running=false;
/** 5分おきの見回りから呼ぶ。1時間たっていなければ何もしない。 */
export async function runYahooPaidDates({accounts,rpc,storage,log=async()=>{},fetchPage=(...args)=>fetch(...args),sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),now=Date.now}){
 const labels=(accounts||[]).filter(a=>a.enabled&&a.site==='auctions').map(a=>a.label);
 if(running||!labels.length)return null;
 running=true;
 try{
  const {yahooPaidDates:last={}}=await storage.get('yahooPaidDates');
  if(now()-(last.startedAt||0)<PAID_CHECK_MS&&now()>=(last.startedAt||0)||now()<(last.pausedUntil||0))return null;
  const status={startedAt:now(),checked:0,filled:0,error:null};
  const save=()=>storage.set({yahooPaidDates:status});
  await save(); // 途中で止まっても、すぐにはやり直さない
  const ids=await rpc('yahoo_payment_candidates',{p_account_labels:labels});
  if(Array.isArray(ids)&&ids.length){
   const read=reader({fetchPage,sleep,now});
   try{
    for(const id of ids.filter(value=>ID.test(value))){
     const row=await read(id);status.checked++;
     if(await rpc('yahoo_payment_record',{p_item_id:id,p_result:row.result,p_paid_at:row.paidAt??null})){status.filled++;await log('info','支払い日を入れました',{itemId:id});}
    }
   }catch(error){
    if(!(error instanceof Stop))throw error;
    status.error=error.message;if(error.pause)status.pausedUntil=now()+PAUSE_MS;
    await log('info','支払い日の確認を止めました：'+error.message);
   }
  }
  await save();return status;
 }finally{running=false;}
}
