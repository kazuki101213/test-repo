// 2026-12-03：危険物などでFBAに送れない商品を、出品前に自己発送へ切り替える（管理者のみ）。
// Amazonの出品の配送方式を自己発送（在庫1）に変え、在庫の販売先と出品受付の販売先を合わせる。
import {createClient} from 'npm:@supabase/supabase-js@2.45.4';
import {amazonCredentials,AmazonAccountError,type AmazonAccountId} from '../_shared/amazonAccounts.ts';
import {expectedSellerIds} from '../_shared/amazonTenant.ts';
const marketplace='A1VC38T7YXB528',endpoint='https://sellingpartnerapi-fe.amazon.com';
const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type','Access-Control-Allow-Methods':'POST, OPTIONS','Content-Type':'application/json','Cache-Control':'no-store'};
type Obj=Record<string,any>;
export class SafeError extends Error{constructor(public status:number,message:string){super(message)}}
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
// 3アプリ化 第5段階：出品者IDはアプリごとの設定から。設定が無いアプリは今までの値。
const sellers:Record<AmazonAccountId,string>=expectedSellerIds({'amazon-1':'A1WI3OGPE43N2T','amazon-2':'A3E7BXJWH9TP11'});
export type SwitchApi={inspectFba:(sku:string)=>Promise<{httpStatus:number;rows:Obj[]}>;get:(sku:string)=>Promise<Obj|null>;patch:(sku:string,body:Obj)=>Promise<Obj>};
function issues(data:Obj|null):string[]{return(Array.isArray(data?.issues)?data!.issues:[]).filter((v:Obj)=>v.severity==='ERROR').slice(0,5).map((v:Obj)=>{const code=/^[\w.-]{1,80}$/.test(v.code??'')?v.code:'ERROR';const message=typeof v.message==='string'&&!/token|secret|authorization|password|Bearer/i.test(v.message)?v.message.slice(0,450):'';return code+(message?'：'+message:'');});}
function productType(listing:Obj){const type=listing.summaries?.find((v:Obj)=>v.marketplaceId===marketplace)?.productType;return typeof type==='string'&&/^[A-Z][A-Z0-9_]{0,199}$/.test(type)?type:'PRODUCT';}
async function amazon(id:AmazonAccountId):Promise<SwitchApi>{
 const c=amazonCredentials(id);if(!sellers[id]||c.sellerId!==sellers[id])throw new SafeError(503,'販売先とAmazon出品者IDの設定が一致しません。');
 const r=await fetch('https://api.amazon.com/auth/o2/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',client_id:c.clientId,client_secret:c.clientSecret,refresh_token:c.refreshToken}),signal:AbortSignal.timeout(15000)});
 const token=await r.json().catch(()=>null);if(!r.ok||!token?.access_token)throw new SafeError(502,'Amazonの認証に失敗しました。');
 const h={'x-amz-access-token':token.access_token,'x-amz-date':new Date().toISOString().replace(/[:-]|\.\d{3}/g,''),'Content-Type':'application/json','user-agent':'BussanDelivery/1.0 (Language=TypeScript; Platform=Supabase)'};
 const listing=(sku:string,query:string)=>endpoint+'/listings/2021-08-01/items/'+encodeURIComponent(c.sellerId)+'/'+encodeURIComponent(sku)+'?'+new URLSearchParams({marketplaceIds:marketplace,issueLocale:'ja_JP',includedData:query});
 return{
  inspectFba:async(sku)=>{const res=await fetch(endpoint+'/fba/inventory/v1/summaries?'+new URLSearchParams({granularityType:'Marketplace',granularityId:marketplace,marketplaceIds:marketplace,sellerSkus:sku}),{headers:h,signal:AbortSignal.timeout(15000)});const data=await res.json().catch(()=>null);return{httpStatus:res.status,rows:(data?.payload?.inventorySummaries??[]).filter((v:Obj)=>v.sellerSku===sku)};},
  get:async(sku)=>{const res=await fetch(listing(sku,'summaries,attributes,issues'),{headers:h,signal:AbortSignal.timeout(20000)});if(res.status===404)return null;const data=await res.json().catch(()=>null);if(!res.ok||!data)throw new SafeError(502,'Amazonの出品を確認できません（HTTP '+res.status+'）。');return data;},
  patch:async(sku,body)=>{const res=await fetch(listing(sku,'issues'),{method:'PATCH',headers:h,body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});const data=await res.json().catch(()=>null);if(!res.ok||!data)throw new SafeError(res.status>=500||!res.status?502:res.status,'Amazonが自己発送への切り替えを受け付けませんでした（HTTP '+res.status+'）。'+issues(data).join(' '));return data;},
 };
}
// 2026-12-03：replace だけでは、Amazon側にFBA（AMAZON_JP）の配送設定が残り、FBAのままになった（2558）。
// 2558で確かめた2つの手順を、別々のPATCHで順に送る：①自己発送（在庫1）を入れる ②FBAの配送設定だけを消す。
export const addSelfPatch={op:'replace',path:'/attributes/fulfillment_availability',value:[{fulfillment_channel_code:'DEFAULT',quantity:1}]};
export const removeFbaPatch={op:'delete',path:'/attributes/fulfillment_availability',value:[{fulfillment_channel_code:'AMAZON_JP'}]};
// 2026-12-24：自己発送の商品の説明文《配送》は、出品時（納品アプリ description.ts）と同じ「配送方法は出品ページをご確認ください。」にする。
// FBAの1文（●Amazonの配送センターより配送される為、…）だけを置き換え、ほかの文・節には触らない。直す必要がなければ null。
export const selfShippingLine='●配送方法は出品ページをご確認ください。';
const fbaLine=/●Amazonの配送センターより配送される為、[^●《\r\n]*/;
export function selfShippingNote(note:unknown):string|null{
 if(typeof note!=='string'||!fbaLine.test(note))return null;
 return note.replace(fbaLine,selfShippingLine);
}
// 日本の出品の説明文だけを書き換え、ほかの項目はそのまま残して送る。日本の項目が無ければ何もしない。
function notePatch(remote:Obj):Obj|null{
 const entries:Obj[]=Array.isArray(remote.attributes?.condition_note)?remote.attributes.condition_note:[];
 const index=entries.findIndex((v:Obj)=>v?.marketplace_id===marketplace);
 if(index<0)return null;
 const value=selfShippingNote(entries[index].value);
 if(value===null)return null;
 return{op:'replace',path:'/attributes/condition_note',value:entries.map((v:Obj,i:number)=>i===index?{...v,value}:v)};
}
async function sendPatch(api:SwitchApi,sku:string,remote:Obj,patch:Obj,label:string){
 let result:Obj|null;
 try{result=await api.patch(sku,{productType:productType(remote),patches:[patch]});}
 catch(e){throw new SafeError(e instanceof SafeError&&e.status<500?e.status:502,(e instanceof SafeError?e.message:'')+' Amazonの結果が分からない場合は、もう一度「自己発送に切り替え」を押してください。Amazonの状態を読み直してから進めます。');}
 const errors=issues(result);
 if(result?.status!=='ACCEPTED'||errors.length)throw new SafeError(422,'Amazonが'+label+'を受け付けませんでした。'+errors.join(' '));
}
export async function switchToSelf(svc:any,input:Obj,connect:(id:AmazonAccountId)=>Promise<SwitchApi>=amazon){
 if(!uuid(input?.itemId)||typeof input.expectedSku!=='string')throw new SafeError(400,'対象商品の指定が不正です。');
 const {data:item,error}=await svc.from('items').select('id,sku,asin,status,sales_channel').eq('id',input.itemId).single();
 if(error||!item)throw new SafeError(404,'商品が見つかりません。');
 if(item.sku!==input.expectedSku)throw new SafeError(409,'SKUが変更されています。画面を開き直してください。');
 const from=String(item.sales_channel??'');
 const to=from==='FBA2'?'自己発送2':['FBA','FBA1'].includes(from)?'自己発送1':null;
 if(!to||item.status!=='商品登録前')throw new SafeError(409,'出品前のFBAの商品だけ自己発送に切り替えられます。');
 const {data:reserved,error:reservedError}=await svc.from('fba_inbound_items').select('plan_id').eq('item_id',item.id).is('released_at',null).limit(1);
 if(reservedError)throw new SafeError(503,'FBA納品の状況を確認できません。');
 if(reserved?.length)throw new SafeError(409,'FBA納品に入っています。先に納品から外してください。');
 const api=await connect(from==='FBA2'?'amazon-2':'amazon-1');
 const fba=await api.inspectFba(item.sku);
 if(fba.httpStatus!==200)throw new SafeError(502,'AmazonのFBA在庫を確認できません。');
 if(fba.rows.some((row:Obj)=>(row.totalQuantity??0)>0))throw new SafeError(409,'AmazonのFBA在庫に入っているため、自己発送に切り替えられません。');
 const remote=await api.get(item.sku);
 let amazonResult='none';
 if(remote){
  const summary=remote.summaries?.find((v:Obj)=>v.marketplaceId===marketplace);
  if(summary?.asin!==item.asin)throw new SafeError(409,'Amazonの出品のASINが在庫と一致しません。');
  // もう一度押したとき（前回Amazonだけ変わった・結果が不明だった）は、Amazonの今の状態を読んで、自己発送になっていれば送り直さない。
  const entries:Obj[]=remote.attributes?.fulfillment_availability??[],channels=entries.map((v:Obj)=>v.fulfillment_channel_code);
  // 自己発送（在庫1）が入っているか。数量が0・未設定・1以外なら入れ直す。
  const hasSelf=entries.some((v:Obj)=>v.fulfillment_channel_code==='DEFAULT'&&v.quantity===1);
  if(hasSelf&&!channels.includes('AMAZON_JP'))amazonResult='already';
  else{
   const send=(patch:Obj)=>sendPatch(api,item.sku,remote,patch,'自己発送への切り替え');
   if(!hasSelf)await send(addSelfPatch);
   await send(removeFbaPatch);
   amazonResult='patched';
  }
  // 説明文《配送》も自己発送の文に。失敗したらアプリは変えずに止める（もう一度押すと、配送方式は送り直さず説明文だけ直す）。
  const note=notePatch(remote);
  if(note)await sendPatch(api,item.sku,remote,note,'説明文の書き換え');
 }
 const {data:ok,error:switchError}=await svc.rpc('switch_item_to_self_shipping',{p_item:item.id,p_sku:item.sku,p_from:from,p_to:to});
 if(switchError||ok!==true)throw new SafeError(409,'Amazon側は自己発送に変わりましたが、アプリの販売先を変えられませんでした。画面を開き直して、もう一度「自己発送に切り替え」を押してください（Amazonへは送り直しません）。');
 return{switched:true,salesChannel:to,amazon:amazonResult};
}
// 2026-12-24：運用の自動処理（Claude）も、Amazon定期処理と同じトークン（vault の amazon_daily_sync_token）で切り替えられるようにする。
// ユーザー指示「私の作業はないようにして」。確かめ方は amazon-fba-returns などと同じ verify_amazon_cron_token。失敗したら何も変えない。
// 2026-12-24：もう自己発送に切り替えてある商品（出品中・出品前）の説明文《配送》だけを直す（運用のトークン経路のみ）。
export async function fixSelfDescription(svc:any,input:Obj,connect:(id:AmazonAccountId)=>Promise<SwitchApi>=amazon){
 if(!uuid(input?.itemId)||typeof input.expectedSku!=='string')throw new SafeError(400,'対象商品の指定が不正です。');
 const {data:item,error}=await svc.from('items').select('id,sku,asin,status,sales_channel').eq('id',input.itemId).single();
 if(error||!item)throw new SafeError(404,'商品が見つかりません。');
 if(item.sku!==input.expectedSku)throw new SafeError(409,'SKUが変更されています。');
 const channel=String(item.sales_channel??'');
 if(!['自己発送1','自己発送2'].includes(channel)||!['商品登録前','出品中'].includes(item.status))throw new SafeError(409,'出品前・出品中の自己発送の商品だけ説明文を直せます。');
 const api=await connect(channel==='自己発送2'?'amazon-2':'amazon-1');
 const remote=await api.get(item.sku);
 let amazonResult='none';
 if(remote){
  const summary=remote.summaries?.find((v:Obj)=>v.marketplaceId===marketplace);
  if(summary?.asin!==item.asin)throw new SafeError(409,'Amazonの出品のASINが在庫と一致しません。');
  const note=notePatch(remote);
  if(note){await sendPatch(api,item.sku,remote,note,'説明文の書き換え');amazonResult='patched';}
  else amazonResult='already';
 }
 const {data:changed,error:dbError}=await svc.rpc('apply_self_shipping_description',{p_item:item.id,p_sku:item.sku});
 if(dbError)throw new SafeError(409,'Amazonの説明文は直しましたが、アプリの記録を直せませんでした。もう一度実行してください（Amazonは読み直してから進めます）。');
 return{fixed:true,amazon:amazonResult,appRows:changed};
}
export async function switchWithToken(svc:any,token:string,body:unknown,run:(svc:any,input:Obj)=>Promise<Obj>=switchToSelf){
 if(!/^[0-9a-f]{64}$/.test(token))throw new SafeError(401,'定期処理の認証が必要です。');
 const {data:verified,error}=await svc.rpc('verify_amazon_cron_token',{p_token:token});
 if(error||verified!==true)throw new SafeError(401,'定期処理の認証に失敗しました。');
 return run(svc,body as Obj);
}
export async function handler(req:Request):Promise<Response>{
 const respond=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers});
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers});if(req.method!=='POST')return respond(405,{error:'POSTのみ利用できます。'});
 try{
  const options={auth:{persistSession:false,autoRefreshToken:false},db:{schema:'app'}};
  const cronToken=req.headers.get('x-amazon-cron-token');
  if(cronToken!==null){
   if(!/^[0-9a-f]{64}$/.test(cronToken))throw new SafeError(401,'定期処理の認証が必要です。');
   const svc=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,options);
   const input=await req.json().catch(()=>null);
   if(input?.action==='fix-description')return respond(200,await switchWithToken(svc,cronToken,input,fixSelfDescription));
   return respond(200,await switchWithToken(svc,cronToken,input));
  }
  const authorization=req.headers.get('authorization')??'';if(!/^Bearer\s+\S+$/i.test(authorization))throw new SafeError(401,'ログインが必要です。');
  const sb=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_ANON_KEY')!,{...options,global:{headers:{Authorization:authorization}}});
  const {data:user,error:authError}=await sb.auth.getUser(authorization.replace(/^Bearer\s+/i,''));if(authError||!user.user)throw new SafeError(401,'ログインが無効です。');
  const {data:admin,error}=await sb.rpc('is_admin');
  if(error||admin!==true)throw new SafeError(403,'自己発送への切り替えは管理者のみ利用できます。');
  const body=await req.json().catch(()=>null);
  return respond(200,await switchToSelf(createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,options),body));
 }catch(e){return respond(e instanceof SafeError||e instanceof AmazonAccountError?e.status:502,{error:e instanceof SafeError||e instanceof AmazonAccountError?e.message:'自己発送への切り替え結果を確認できません。もう一度押すとAmazonの状態を読み直してから進めます。'});}
}
if(import.meta.main)Deno.serve(handler);
