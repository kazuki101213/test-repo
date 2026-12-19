// 2026-12-19 ユーザー指示「仕入れたものについて、仕入れ先の出品者IDとか全て取ってください。裏でメモとして取って。」
// 手の空いたときに、仕入れた商品の商品ページから出品者の公開情報を読み、管理アプリの裏の表（app.purchase_sellers）に控える。
// 読むだけで、サイトのボタンは何も押さない。ヤフオク・Yahoo!フリマ・ラクマはタブを開かずに読む。
// メルカリは画面を組み立てないと読めないため、裏のタブを1つだけ開いて使い回し、終わったら閉じる。
// 2026-12-19 ユーザー指示「Mercari Shopと楽天をやってください」：Shopsは買ったアカウントの注文画面から、楽天は注文番号の先頭6桁（お店の番号）から読む。
export const SELLER_ITEM_URL={
 auctions:id=>'https://auctions.yahoo.co.jp/jp/auction/'+id,
 flea:id=>'https://paypayfleamarket.yahoo.co.jp/item/'+id,
 rakuma:id=>'https://item.fril.jp/'+id,
 mercari:id=>'https://jp.mercari.com/item/'+id,
 mercari_shops:id=>'https://mercari-shops.com/orders/'+id,
 rakuten:id=>'https://search.rakuten.co.jp/search/mall/?sid='+id.slice(0,6)
};
const FETCH_GAP_MS=4000,FETCH_LIMIT=12,MERCARI_LIMIT=8,COOLDOWN_MS=6*3600000;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const text=(value,max=200)=>typeof value==='string'&&value.trim()?value.trim().slice(0,max):null;
const int=value=>{const n=typeof value==='string'?Number(value.replace(/[,\s]/g,'')):value;return Number.isSafeInteger(n)?n:null;};
const percent=value=>{const n=parseFloat(value);return Number.isFinite(n)&&n>=0&&n<=100?n:null;};
const decode=value=>value.replace(/<[^>]*>/g,'').replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Number(n))).replace(/&quot;/g,'"').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&').trim();
function nextData(html){const m=html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);if(!m)return null;try{return JSON.parse(m[1]);}catch{return null;}}

/** 商品ページのHTMLから出品者を読む。読めないときは null（後でもう一度）。 */
export function parseSellerHtml(site,itemId,html){
 if(site==='auctions'){
  const item=nextData(html)?.props?.pageProps?.initialState?.item?.detail?.item,s=item?.seller;
  if(String(item?.auctionId||'').toLowerCase()!==itemId||!text(s?.aucUserId))return null;
  return {id:text(s.aucUserId),name:text(s.displayName),profileUrl:'https://auctions.yahoo.co.jp/seller/'+encodeURIComponent(s.aucUserId),
   ratingTotal:int(s.rating?.summary),ratingGoodPercent:percent(s.rating?.goodRating),identityVerified:typeof s.isEkycVerified==='boolean'?s.isEkycVerified:null,
   isStore:typeof s.isStore==='boolean'?s.isStore:null,prefecture:text(s.location?.prefecture,20),
   details:{ratingGood:int(s.rating?.ult?.goodPoint),ratingBad:int(s.rating?.ult?.badPoint),hasNickname:s.hasNickname===true,isBestStore:s.isBestStore===true,isExcellentSeller:s.isExcellentSeller===true,isSpeedShipping:s.sellerPerformance?.isSpeedShipping===true,storeName:text(s.storeName)}};
 }
 if(site==='flea'){
  const item=nextData(html)?.props?.initialState?.itemsState?.items?.item,s=item?.seller;
  if(String(item?.id||'').toLowerCase()!==itemId||!text(s?.id))return null;
  return {id:text(s.id),name:text(s.nickname),profileUrl:'https://paypayfleamarket.yahoo.co.jp/user/'+encodeURIComponent(s.id),
   ratingTotal:int(s.rating?.total),ratingGoodPercent:percent(s.rating?.goodRatio),identityVerified:typeof s.isKycCompleted==='boolean'?s.isKycCompleted:null,isStore:null,prefecture:null,
   details:{deleted:s.deleted===true,isTrusted:s.isTrusted===true,isGold:s.isGold===true,shipBadgeLevel:text(s.shipBadgeLevel,50),tradingRecord:text(s.tradingRecord?.displayLabel,50)}};
 }
 if(site==='rakuma'){
  // 見出しの「自分のショップ」と取り違えないよう、商品の出品者の枠（header-shopinfo）の中だけを読む。
  const at=html.indexOf('header-shopinfo shopinfo-area');if(at<0||!html.includes('/'+itemId))return null;
  const box=html.slice(at,at+30000),id=box.match(/https:\/\/fril\.jp\/shop\/([0-9a-z_-]{3,64})"/i)?.[1];if(!id)return null;
  const reviews=[...box.matchAll(/icon_review_(sun|cloud|rain)"><\/i>\s*<span>([\d,]+)<\/span>/g)],count=kind=>int(reviews.find(m=>m[1]===kind)?.[2]);
  const good=count('sun'),normal=count('cloud'),bad=count('rain'),total=[good,normal,bad].every(n=>n!==null)?good+normal+bad:null;
  const name=box.match(/header-shopinfo__user-name">([\s\S]*?)<\/p>/)?.[1],shop=box.match(/header-shopinfo__shop-name[^>]*>([\s\S]*?)<\/p>/)?.[1];
  return {id,name:name?text(decode(name)):null,profileUrl:'https://fril.jp/shop/'+id,ratingTotal:total,ratingGoodPercent:total?Math.round(good/total*10000)/100:null,
   identityVerified:/header-shopinfo__verified-badge-item/.test(box.slice(0,12000)),isStore:null,prefecture:null,details:{shopName:shop?text(decode(shop)):null,ratingGood:good,ratingNormal:normal,ratingBad:bad}};
 }
 if(site==='rakuten'){
  // お店の番号で絞った商品一覧。同じ番号のお店の名前とURLだけを読む（ログイン不要）。
  const shopId=itemId.slice(0,6),m=html.match(new RegExp('"shop":\\{"name":("(?:[^"\\\\]|\\\\.)*"),"id":'+shopId+',"code":"[^"]*","urlCode":"([a-z0-9_-]{1,64})"','i'));if(!m)return null;
  let name;try{name=JSON.parse(m[1]);}catch{return null;}
  return {id:shopId,name:text(name),profileUrl:'https://www.rakuten.co.jp/'+m[2]+'/',ratingTotal:null,ratingGoodPercent:null,identityVerified:null,isStore:true,prefecture:null,details:{shopCode:m[2]}};
 }
 return null;
}

/** メルカリの商品ページの中で動かす（この関数だけで完結させる）。 */
export function readMercariSeller(expected){
 if(location.hostname!=='jp.mercari.com'||location.pathname.replace(/\/$/,'')!=='/item/'+expected)return {state:'other'};
 const main=document.querySelector('main');if(!main)return {state:'wait'};
 const links=[...main.querySelectorAll('a[href*="/user/profile/"]')].map(a=>({id:new URL(a.href).pathname.match(/^\/user\/profile\/(\d{1,20})\/?$/)?.[1],label:a.getAttribute('aria-label')||''})).filter(a=>a.id&&/件のレビュー/.test(a.label));
 const ids=[...new Set(links.map(a=>a.id))];
 if(ids.length===1)return {state:'ok',id:ids[0],label:links[0].label,badges:[...new Set([...main.querySelectorAll('[data-testid="seller-badge"]')].map(e=>e.innerText.trim()).filter(Boolean))].slice(0,10)};
 if(/ページが見つかりませんでした|この商品は削除されました|お探しのページはURLが間違っているか/.test(main.innerText||''))return {state:'missing'};
 return {state:'wait'};
}
export function mercariSeller(row){
 const m=String(row.label).match(/^([\s\S]*), ([\d,]+)件のレビュー(?:, 5段階評価中([\d.]+))?(, 本人確認済)?/);if(!m||!row.id)return null;
 const score=m[3]===undefined?null:Number(m[3]);
 return {id:row.id,name:text(m[1]),profileUrl:'https://jp.mercari.com/user/profile/'+row.id,ratingTotal:int(m[2]),ratingGoodPercent:null,ratingScore:score>=0&&score<=5?score:null,identityVerified:!!m[4],isStore:null,prefecture:null,details:{badges:row.badges||[]}};
}

/** メルカリShopsの注文画面の中で動かす（この関数だけで完結させる）。別のアカウントの注文は開けないので「ページなし」とは決めない。 */
export function readShopsSeller(expected){
 if(location.hostname!=='mercari-shops.com'||location.pathname.replace(/\/$/,'')!=='/orders/'+expected)return {state:'other'};
 const links=[...document.querySelectorAll('a[data-testid="seller-link"]')].map(a=>({m:new URL(a.href).pathname.match(/^\/shops\/([A-Za-z0-9]{16,40})(\/reviews)?\/?$/),label:(a.innerText||'').trim()})).filter(a=>a.m);
 const ids=[...new Set(links.map(a=>a.m[1]))],name=links.find(a=>!a.m[2]&&a.label)?.label;
 if(ids.length!==1||!name)return {state:'wait'};
 return {state:'ok',id:ids[0],name,reviews:links.find(a=>a.m[2])?.label||''};
}
export function shopsSeller(row){
 if(!row.id||!text(row.name))return null;
 return {id:row.id,name:text(row.name),profileUrl:'https://mercari-shops.com/shops/'+row.id,ratingTotal:/^[\d,]+$/.test(row.reviews)?int(row.reviews):null,ratingGoodPercent:null,ratingScore:null,identityVerified:null,isStore:true,prefecture:null,details:{}};
}

async function cooling(storage,site){const {purchaseSellerCooldown={}}=await storage.get('purchaseSellerCooldown');return Date.now()<(purchaseSellerCooldown[site]||0);}
async function coolDown(storage,site,log,why){
 const {purchaseSellerCooldown={}}=await storage.get('purchaseSellerCooldown');
 await storage.set({purchaseSellerCooldown:{...purchaseSellerCooldown,[site]:Date.now()+COOLDOWN_MS}});
 await log('info','仕入れ先の控え：'+site+'の読み取りを6時間休みます（'+why+'）');
}

/** タブを開かずに読む3サイト。 */
export async function collectFetchedSellers(site,{rpc,fetchPage=fetch,storage,log,sleep=pause}){
 if(await cooling(storage,site))return 0;
 const ids=await rpc('purchase_seller_claim',{p_site:site,p_limit:FETCH_LIMIT});if(!Array.isArray(ids))return 0;
 let saved=0,failed=0;
 for(const [index,id] of ids.entries()){
  if(index)await sleep(FETCH_GAP_MS);
  const response=await fetchPage(SELLER_ITEM_URL[site](id),{credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(20000)}).catch(()=>null);
  if(response&&[401,403,429,503].includes(response.status)){await coolDown(storage,site,log,'HTTP '+response.status);break;}
  const seller=!response?null:[404,410].includes(response.status)?{missing:true}:response.ok?parseSellerHtml(site,id,await response.text()):null;
  if(!seller){if(++failed>=4&&!saved){await coolDown(storage,site,log,'続けて読めない');break;}continue;}
  if(await rpc('purchase_seller_record',{p_site:site,p_item_id:id,p_seller:seller}))saved++;
 }
 return saved;
}

/** メルカリとメルカリShops：裏のタブ1つだけ。ほかの作業が始まったら途中でやめ、自分のタブは必ず閉じる。 */
const TAB_SITES={mercari:{read:readMercariSeller,seller:mercariSeller},mercari_shops:{read:readShopsSeller,seller:shopsSeller}};
export const collectMercariSellers=deps=>collectTabSellers('mercari',deps);
export const collectShopsSellers=deps=>collectTabSellers('mercari_shops',deps);
async function collectTabSellers(site,{account=null,rpc,tabs,scripting,storage,log,shouldStop=async()=>false,sleep=pause}){
 // 前回、途中で止まって残ったタブがあれば先に閉じる（自分で開いた番号で、商品ページのままのときだけ）。
 const {purchaseSellerTab}=await storage.get('purchaseSellerTab');
 if(purchaseSellerTab){const old=await tabs.get(purchaseSellerTab.id).catch(()=>null);if(old&&old.url===purchaseSellerTab.url&&!old.active)await tabs.remove(old.id).catch(()=>{});await storage.set({purchaseSellerTab:null});}
 if(await cooling(storage,site))return 0;
 const ids=await rpc('purchase_seller_claim',{p_site:site,p_limit:MERCARI_LIMIT,...(site==='mercari_shops'?{p_account:account}:{})});if(!Array.isArray(ids)||!ids.length)return 0;
 let tab=null,saved=0,failed=0;
 try{
  for(const id of ids){
   if(await shouldStop())break;
   const url=SELLER_ITEM_URL[site](id);
   tab=tab?await tabs.update(tab.id,{url}):await tabs.create({url,active:false});
   await storage.set({purchaseSellerTab:{id:tab.id,url}});
   let row={state:'wait'};
   for(let waited=0;waited<15000&&['wait','other'].includes(row.state);waited+=500){
    await sleep(500);
    row=(await scripting.executeScript({target:{tabId:tab.id},func:TAB_SITES[site].read,args:[id]}).catch(()=>null))?.[0]?.result||{state:'wait'};
   }
   const seller=row.state==='missing'?{missing:true}:row.state==='ok'?TAB_SITES[site].seller(row):null;
   if(!seller){if(++failed>=3&&!saved){await coolDown(storage,site,log,'続けて読めない');break;}continue;}
   if(await rpc('purchase_seller_record',{p_site:site,p_item_id:id,p_seller:seller}))saved++;
  }
 }finally{
  if(tab)await tabs.remove(tab.id).catch(()=>{});
  await storage.set({purchaseSellerTab:null});
 }
 return saved;
}

let fetching=false;
/** 画面を開かない分（楽天も）。タブを使わないので、ほかの作業と並んで動いてよい。 */
export async function runFetchedSellers({sites,...deps}){
 if(fetching)return;fetching=true;
 try{
  const results=await Promise.allSettled(sites.filter(site=>site!=='mercari').map(site=>collectFetchedSellers(site,deps)));
  const errors=results.filter(r=>r.status==='rejected').map(r=>String(r.reason?.message).slice(0,200));
  const saved=results.reduce((sum,r)=>sum+(r.status==='fulfilled'?r.value:0),0);
  await deps.storage.set({purchaseSellerStatus:{at:new Date().toISOString(),saved,errors}});
 }finally{fetching=false;}
}
