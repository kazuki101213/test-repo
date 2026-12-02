import {useCallback,useEffect,useRef,useState} from 'react';
import {cachedInventoryPage,fetchInventoryPage,mergeInventoryPage,rememberInventoryPage,type InventoryScope,type InventoryPage} from '@bussan/shared';
// Filters are serialized: callers can build objects during render without restarting requests.
export function useInventoryPage<T extends {id:string}>(scope:InventoryScope,owner:string,filters:Record<string,unknown>,all=false){
 const serialized=JSON.stringify(filters),key=owner+':'+scope+':'+serialized;
 const [window,setWindow]=useState({key,limit:50});
 const limit=all?10000:window.key===key?window.limit:50;
 const [state,setState]=useState<{key:string;page?:InventoryPage<T>;loading:boolean;error:string|null}>(()=>({key,page:cachedInventoryPage<T>(key),loading:true,error:null}));
 const refreshRef=useRef<()=>Promise<void>>(async()=>{});
 const firstLoad=useRef(true);
 // 画面を開いたときの条件。端末に残すのはこの条件の一覧だけ（検索の結果は残さない）。
 const openKey=useRef(key);
 useEffect(()=>{
  let active=true,busy=false;const controller=new AbortController();
  let page=cachedInventoryPage<T>(key);let lastCheck=0;
  setState({key,page,loading:!page,error:null});
  const refresh=async(force=false)=>{
   if(!active||busy||(!force&&Date.now()-lastCheck<5000))return;
   busy=true;
   try{
    let snapshot=await fetchInventoryPage<T>(scope,JSON.parse(serialized),limit,page?.fingerprints??{},controller.signal);
    if(!active)return;
    if(all&&snapshot.total>10000)throw new Error('対象が多いため、検索条件を絞り込んでください。');
    let rows:T[];
    try{rows=mergeInventoryPage(page?.rows??[],snapshot);}
    catch{
     // 手元の一覧と差分が合わないとき（「さらに表示」など）は、差分を使わずに全部読み直す。
     snapshot=await fetchInventoryPage<T>(scope,JSON.parse(serialized),limit,{},controller.signal);
     if(!active)return;
     rows=mergeInventoryPage([],snapshot);
    }
    page={rows,fingerprints:snapshot.unchanged?(page?.fingerprints??{}):{...snapshot.fingerprints,...(snapshot.revision?{__revision:snapshot.revision}:{})},total:snapshot.total,limit,checkedAt:Date.now()};
    rememberInventoryPage(key,page,key===openKey.current);lastCheck=Date.now();setState({key,page,loading:false,error:null});
   }catch(cause){
    if(!active)return;
    const message=typeof cause==='object'&&cause&&'message' in cause?String(cause.message):String(cause);
    const timedOut=typeof cause==='object'&&cause&&'code' in cause&&cause.code==='57014'||message.includes('statement timeout');
    setState(current=>({...current,key,loading:false,error:timedOut?'在庫の読み込みに時間がかかっています。':message}));
   }
   finally{busy=false;}
  };
  refreshRef.current=()=>refresh(true);
  const visible=()=>{if(document.visibilityState==='visible')void refresh();};
  // Debounce typing, and reuse fingerprints on tab return instead of loading the catalog again.
  // 2026-12-02：開いた最初は待たずに読み込む（待つのは、検索の入力中に読み込みが連発しないため）。
  const initial=setTimeout(()=>void refresh(true),firstLoad.current?0:200);firstLoad.current=false;
  const timer=setInterval(visible,300000);
  windowGlobal().addEventListener('focus',visible);document.addEventListener('visibilitychange',visible);
  return()=>{active=false;controller.abort();clearTimeout(initial);clearInterval(timer);windowGlobal().removeEventListener('focus',visible);document.removeEventListener('visibilitychange',visible);};
 },[key,limit,all]);
 const page=state.key===key?state.page:cachedInventoryPage<T>(key);
 const updateRow=useCallback((row:T)=>{
  const current=cachedInventoryPage<T>(key);if(!current)return;
  // The next diff must revalidate server-derived parent/accessory values after a local save.
  const fingerprints={...current.fingerprints};delete fingerprints[row.id];
  const next={...current,rows:current.rows.map(item=>item.id===row.id?{...item,...row}:item),fingerprints};
  rememberInventoryPage(key,next,key===openKey.current);setState(s=>s.key===key?({...s,page:next}):s);void refreshRef.current();
 },[key]);
 const error=state.key===key?state.error:null;
 return {rows:page?.rows??[],total:page?.total??0,hasPage:!!page,more:!all&&(page?.total??0)>limit,
 // 「さらに表示」を押して、増やした件数をまだ読み込めていない間はtrue。
 loadingMore:!all&&!!page&&page.limit<limit&&!error,loading:state.key!==key||state.loading,error,
 refresh:()=>refreshRef.current(),loadMore:()=>setWindow({key,limit:limit+50}),updateRow};
}
const windowGlobal=()=>globalThis.window;
