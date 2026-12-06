import {getSupabase} from './supabase';
import {staffDisplayName} from './staffNames';
import {inventoryFiltersForQuery,type InventoryFilters} from './stateSearch';
import {isPlainObject,readDeviceCache,writeDeviceCache} from './deviceCache';
export type InventoryScope='delivery'|'delivery-all'|'management';
// 2026-12-06：在庫の検索で絞り込まずに当たりへ動かすとき（filters.jump）、offset＝読んだ窓の先頭のグループの並び順、hits＝当たった行とそのグループの並び順。
export type InventoryHit={id:string;rank:number};
export interface InventorySnapshot<T>{rows:T[];ids:string[];fingerprints:Record<string,string>;total:number;unchanged?:boolean;revision?:string;offset?:number;hits?:InventoryHit[]|null}
export interface InventoryPage<T>{rows:T[];fingerprints:Record<string,string>;total:number;limit:number;checkedAt:number;offset?:number;hits?:InventoryHit[]|null}
export function mergeInventoryPage<T extends {id:string}>(previous:T[],snapshot:InventorySnapshot<T>):T[]{
 if(snapshot.unchanged)return previous;
 const rows=new Map(previous.map(row=>[row.id,row]));
 for(const row of snapshot.rows)rows.set(row.id,row);
 return snapshot.ids.map(id=>{const row=rows.get(id);if(!row)throw new Error('在庫の差分を復元できません。再読み込みしてください。');return row;});
}
const cache=new Map<string,InventoryPage<{id:string}>>();
// 2026-12-02：在庫を開いた直後に前回の一覧をすぐ見せる。画面ごと（管理・納品・納品の全商品）に、画面を開いたときの条件の一覧1つだけを端末に残す。
// （検索した結果は残さない。残すと、次に開いたときの一覧と条件が合わず、すぐ出せないため）
// key は「担当者ID|権限:画面:条件」。担当者IDで分け、権限・画面ごとに1つ。条件が違えば使わない。
// 残すのは、表示件数が100グループ以下で行（付属品を含む）が150行以下の一覧だけ。
const DEVICE_ROWS_LIMIT=150;
type DevicePage={key:string;page:InventoryPage<{id:string}>};
const deviceSlot=(key:string)=>{const [owner,scope]=key.split(':');const [user,role]=(owner??'').split('|');return user&&scope?{owner:user,slot:'inventory:'+scope+':'+(role||'-')}:null;};
const isDevicePage=(value:unknown):value is DevicePage=>{
 if(!isPlainObject(value)||typeof value.key!=='string'||!isPlainObject(value.page))return false;
 const {rows,fingerprints,total,limit,checkedAt}=value.page;
 if(!Array.isArray(rows)||rows.length>DEVICE_ROWS_LIMIT||!isPlainObject(fingerprints))return false;
 if(!Number.isInteger(total)||(total as number)<0||!Number.isInteger(limit)||(limit as number)<1||(limit as number)>100||!Number.isFinite(checkedAt))return false;
 const ids=new Set<string>();
 for(const row of rows){if(!isPlainObject(row)||typeof row.id!=='string'||ids.has(row.id))return false;ids.add(row.id);}
 return Object.entries(fingerprints).every(([id,mark])=>typeof mark==='string'&&(id==='__revision'||ids.has(id)));
};
export function cachedInventoryPage<T extends {id:string}>(key:string):InventoryPage<T>|undefined{
 const page=cache.get(key);
 if(page&&Date.now()-page.checkedAt<=300000)return page as InventoryPage<T>;
 cache.delete(key);
 // アプリの中に無ければ、端末に残した前回の一覧（同じ条件のときだけ）。表示したあと、いつもどおり裏で読み直す。
 const slot=deviceSlot(key);if(!slot)return undefined;
 const saved=readDeviceCache<DevicePage>(slot.owner,slot.slot,isDevicePage);
 return saved?.key===key?saved.page as InventoryPage<T>:undefined;
}
export function rememberInventoryPage<T extends {id:string}>(key:string,page:InventoryPage<T>,onDevice=false){
 cache.delete(key);cache.set(key,page);while(cache.size>8)cache.delete(cache.keys().next().value!);
 // onDevice は「画面を開いたときの条件」の一覧だけ（呼び出し側が決める）。
 const slot=deviceSlot(key);
 if(onDevice&&slot&&page.limit<=100&&page.rows.length<=DEVICE_ROWS_LIMIT)writeDeviceCache(slot.owner,slot.slot,{key,page});
}
export async function fetchInventoryPage<T extends {id:string}>(scope:InventoryScope,filters:Record<string,unknown>,limit:number,known:Record<string,string>={},signal?:AbortSignal):Promise<InventorySnapshot<T>>{
 if(filters.from&&filters.to&&String(filters.from)>String(filters.to))throw new Error('仕入日の終了日は、開始日以降の日付を選んでください。');
 // 2026-12-03：画面の「FBA」「自己発送」「Yahoo!フリマ」をデータベースの値に広げて渡す。
 if(filters.states&&typeof filters.states==='object')filters={...filters,states:inventoryFiltersForQuery(filters.states as InventoryFilters)};
 let request=scope==='delivery-all' ? getSupabase().rpc('read_delivery_catalog_page',{p_filters:filters,p_limit:limit,p_known:known}) : getSupabase().rpc('read_inventory_page',{p_scope:scope,p_filters:filters,p_limit:limit,p_known:known});
 if(signal)request=request.abortSignal(signal);
 const {data,error}=await request;if(error)throw error;
 const snapshot=data as InventorySnapshot<T>;
 if(scope==='delivery'||scope==='delivery-all')snapshot.rows=snapshot.rows.map(row=>{const task=row as T & {deliverer_name?:string|null};return {...row,deliverer_name:staffDisplayName(task.deliverer_name)};});
 return snapshot;
}
export async function fetchCompleteInventory<T extends {id:string}>(scope:InventoryScope,filters:Record<string,unknown>):Promise<T[]>{
 const page=await fetchInventoryPage<T>(scope,filters,10000);
 if(page.total>10000)throw new Error('対象が多いため、条件を絞り込んでから再実行してください。');
 return mergeInventoryPage([],page);
}
