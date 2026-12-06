import {useCallback,useEffect,useRef,useState} from 'react';
import {cachedInventoryPage,fetchInventoryPage,mergeInventoryPage,rememberInventoryPage,type InventoryScope,type InventoryPage} from '@bussan/shared';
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
export function useInventoryPage<T extends {id:string}>(scope:InventoryScope,owner:string,filters:Record<string,unknown>,all=false,enabled=true){
 const serialized=JSON.stringify(filters),key=owner+':'+scope+':'+serialized;
 const [window,setWindow]=useState({key,limit:50});
 const limit=all?10000:window.key===key?window.limit:50;
 const [state,setState]=useState<{key:string;page?:InventoryPage<T>;loading:boolean;error:string|null}>(()=>({key,page:cachedInventoryPage<T>(key),loading:true,error:null}));
 const refreshRef=useRef<()=>Promise<void>>(async()=>{});
 const firstLoad=useRef(true);
 // 画面を開いたときの条件。端末に残すのはこの条件の一覧だけ（検索の結果は残さない）。
 const openKey=useRef(key);
 const requestQueue=useRef<Promise<void>>(Promise.resolve());
 useEffect(()=>{
  // 使わないとき（在庫の検索の当たりを読む必要がないとき）は読み込まない。
  if(!enabled){setState({key,loading:false,error:null});refreshRef.current=async()=>{};return;}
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
     return await fetchInventoryPage<T>(scope,JSON.parse(serialized),limit,page?.fingerprints??{},controller.signal);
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
     page={rows:mergeInventoryPage(page?.rows??[],snapshot),fingerprints:snapshot.unchanged?(page?.fingerprints??{}):{...snapshot.fingerprints,...(snapshot.revision?{__revision:snapshot.revision}:{})},total:snapshot.total,limit,checkedAt:Date.now()};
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
  const timer=setInterval(visible,300000);
  windowGlobal().addEventListener('focus',visible);document.addEventListener('visibilitychange',visible);
  return()=>{active=false;clearTimeout(initial);clearInterval(timer);windowGlobal().removeEventListener('focus',visible);document.removeEventListener('visibilitychange',visible);};
 },[key,limit,all,enabled]);
 const page=state.key===key?state.page:cachedInventoryPage<T>(key);
 const updateRow=useCallback((row:T)=>{
  const current=cachedInventoryPage<T>(key);if(!current)return;
  // The next diff must revalidate server-derived parent/accessory values after a local save.
  const fingerprints={...current.fingerprints};delete fingerprints[row.id];
  const next={...current,rows:current.rows.map(item=>item.id===row.id?row:item),fingerprints};
  rememberInventoryPage(key,next,key===openKey.current);setState(s=>s.key===key?({...s,page:next}):s);void refreshRef.current();
 },[key]);
 return {rows:page?.rows??[],total:page?.total??0,hasPage:!!page,more:!all&&(page?.total??0)>limit,loading:state.key!==key||state.loading,error:state.key===key?state.error:null,
 refresh:()=>refreshRef.current(),loadMore:()=>setWindow({key,limit:limit+50}),updateRow};
}
const windowGlobal=()=>globalThis.window;
