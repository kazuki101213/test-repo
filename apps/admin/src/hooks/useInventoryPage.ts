import {useCallback,useEffect,useRef,useState} from 'react';
import {cachedInventoryPage,fetchInventoryPage,mergeInventoryPage,pollWhileInUse,rememberInventoryPage,type InventoryScope,type InventoryPage} from '@bussan/shared';
// 2026-12-06：在庫の検索で絞り込まずに当たりへ動かすとき、窓をこれ以上離れた当たりへは読み足さずに窓ごと移す（たくさん読むと遅いため）。
// 2026-12-06 本番確認：窓を広げすぎると1回の読み込みが重くなるので、すぐ近く（40グループ以内）だけ広げる。
const jumpReach=40;
const filterDebounceMs=450;
const requestDeadlineMs=15_000;
const isStatementTimeout=(cause:unknown)=>typeof cause==='object'&&cause!==null&&'code' in cause&&cause.code==='57014';
// 2026-12-02：15秒の打ち切り（AbortError）も時間切れとして扱う。英語の「AbortError: signal is aborted without reason」を出さない。
const isDeadline=(cause:unknown)=>typeof cause==='object'&&cause!==null&&((('name' in cause)&&cause.name==='AbortError')||(('message' in cause)&&/AbortError|signal is aborted/.test(String(cause.message))));
const isSlow=(cause:unknown)=>isStatementTimeout(cause)||isDeadline(cause);
const inventoryError=(cause:unknown)=>isSlow(cause)
 ?'在庫の読み込みに時間がかかっています。もう一度読み込んでください。'
 :cause instanceof Error?cause.message:typeof cause==='object'&&cause!==null&&'message' in cause?String(cause.message):String(cause);

// Filters are serialized: callers can build objects during render without restarting requests.
export function useInventoryPage<T extends {id:string}>(scope:InventoryScope,owner:string,filters:Record<string,unknown>,all=false){
 const serialized=JSON.stringify(filters),key=owner+':'+scope+':'+serialized;
 // jump（filters.jump）：検索の文字で絞らずに全部を並べ、当たりの前後だけ（窓）を読む。offset は窓の先頭（null は最初の当たりの少し前をデータベースが決める）。
 const jump=filters.jump===true;
 const [window,setWindow]=useState<{key:string;limit:number;offset:number|null}>({key,limit:50,offset:null});
 const limit=all?10000:window.key===key?window.limit:50;
 const requestOffset=!jump?null:all?0:window.key===key?window.offset:null;
 const [state,setState]=useState<{key:string;page?:InventoryPage<T>;loading:boolean;error:string|null}>(()=>({key,page:cachedInventoryPage<T>(key),loading:true,error:null}));
 const refreshRef=useRef<()=>Promise<void>>(async()=>{});
 const firstLoad=useRef(true);
 // 画面を開いたときの条件。端末に残すのはこの条件の一覧だけ（検索の結果は残さない）。
 const openKey=useRef(key);
 const requestQueue=useRef<Promise<void>>(Promise.resolve());
 useEffect(()=>{
  let active=true,busy=false;
  let page=cachedInventoryPage<T>(key);let lastCheck=0;
  setState({key,page,loading:!page,error:null});
  const refresh=async(force=false)=>{
   if(!active||busy||(!force&&Date.now()-lastCheck<5000))return;
   busy=true;
   const fetchPage=async()=>{
    const controller=new AbortController();
    const deadline=setTimeout(()=>controller.abort(),requestDeadlineMs);
    try {
     const sent=JSON.parse(serialized);if(requestOffset!==null)sent.offset=requestOffset;
     return await fetchInventoryPage<T>(scope,sent,limit,page?.fingerprints??{},controller.signal);
    }finally{clearTimeout(deadline);}
   };
   // A canceled browser request can leave its database query running. Wait for
   // the current request and skip any queued conditions that are already stale.
   const request=requestQueue.current.then(async()=>{
    if(!active)return;
    try{
     let snapshot;
     try{snapshot=await fetchPage();}
     catch(cause){
      // 混雑で時間切れ・打ち切りになったときは、少し待って1回だけ読み直す。
      if(!active||!isSlow(cause))throw cause;
      // 15秒の打ち切りのあとは、データベースが混んでいるので3秒あけてから読み直す（すぐ重ねて混ませないため）。
      await new Promise(resolve=>setTimeout(resolve,isDeadline(cause)?3000:filterDebounceMs));
      if(!active)return;
      snapshot=await fetchPage();
     }
     if(!active)return;
     if(all&&snapshot.total>10000)throw new Error('対象が多いため、検索条件を絞り込んでください。');
     page={rows:mergeInventoryPage(page?.rows??[],snapshot),fingerprints:snapshot.unchanged?(page?.fingerprints??{}):{...snapshot.fingerprints,...(snapshot.revision?{__revision:snapshot.revision}:{})},total:snapshot.total,limit,checkedAt:Date.now(),...(jump?{offset:snapshot.offset??0,hits:snapshot.hits??page?.hits??[]}:{})};
     rememberInventoryPage(key,page,key===openKey.current);lastCheck=Date.now();setState({key,page,loading:false,error:null});
    }catch(cause){if(active)setState(current=>({...current,key,loading:false,error:inventoryError(cause)}));}
   });
   requestQueue.current=request;
   try{await request;}finally{busy=false;}
  };
  refreshRef.current=()=>refresh(true);
  const visible=()=>{if(document.visibilityState==='visible')void refresh();};
  // Debounce typing, and reuse fingerprints on tab return instead of loading the catalog again.
  // 2026-12-02：開いた最初は待たずに読み込む（待つのは、検索の入力中に読み込みが連発しないため）。
  const initial=setTimeout(()=>void refresh(true),firstLoad.current?0:filterDebounceMs);firstLoad.current=false;
  const stop=pollWhileInUse(visible,300000);
  windowGlobal().addEventListener('focus',visible);document.addEventListener('visibilitychange',visible);
  return()=>{active=false;clearTimeout(initial);stop();windowGlobal().removeEventListener('focus',visible);document.removeEventListener('visibilitychange',visible);};
 },[key,limit,all,requestOffset]);
 const page=state.key===key?state.page:cachedInventoryPage<T>(key);
 const updateRow=useCallback((row:T)=>{
  const current=cachedInventoryPage<T>(key);if(!current)return;
  // The next diff must revalidate server-derived parent/accessory values after a local save.
  const fingerprints={...current.fingerprints};delete fingerprints[row.id];
  const next={...current,rows:current.rows.map(item=>item.id===row.id?row:item),fingerprints};
  rememberInventoryPage(key,next,key===openKey.current);setState(s=>s.key===key?({...s,page:next}):s);void refreshRef.current();
 },[key]);
 // 読み終えた窓の先頭（jump のときだけ 0 以外になる）。窓を変えるときは、この値に固定してから広げる。
 const offset=jump&&!all?(page?.offset??0):0;
 const total=page?.total??0;
 const setRange=(start:number,count:number)=>setWindow({key,offset:jump?Math.max(0,start):null,limit:Math.min(10000,Math.max(1,count))});
 return {rows:page?.rows??[],total,hasPage:!!page,more:!all&&total>offset+limit,loading:state.key!==key||state.loading,error:state.key===key?state.error:null,
 offset,earlier:jump&&!all&&offset>0,hits:jump?(page?.hits??null):null,
 refresh:()=>refreshRef.current(),loadMore:()=>setRange(offset,limit+50),
 // 上へ前の商品を読み足す（50グループずつ）。
 loadEarlier:()=>{if(!jump||all||offset<=0)return;const start=Math.max(0,offset-50);setRange(start,limit+offset-start);},
 /** 並び順 rank のグループが窓に入るようにする。近ければ窓を広げ、遠ければ窓ごと移す。 */
 jumpTo:(rank:number)=>{
  if(!jump||all||!page||rank<0)return;
  const end=offset+limit;
  if(rank>=offset&&rank<end)return;
  if(rank>=end&&rank<end+jumpReach)setRange(offset,rank-offset+40);
  else if(rank<offset&&rank>=offset-jumpReach){const start=Math.max(0,rank-10);setRange(start,limit+offset-start);}
  else setRange(rank-10,50);
 },
 updateRow};
}
const windowGlobal=()=>globalThis.window;
