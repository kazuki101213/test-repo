// 2026-12-22 ユーザー指示「ヤフオクとかの場合、着払いが多いから、着払いの時は納品担当者への申し送りのところに着払いを書くようにして、自動的に」
// 仕入れ登録で仕入れリストのヤフオクの行を開いたときに、管理アプリが呼ぶ。
// 出品ページ（公開ページ、ログイン不要）の送料の設定を読み、着払いかどうかを返す。タブは開かない（サーバーから読む）。
// 読めた値は仕入れリストの行に残し、2回目からはページを開かない。読めなければ null（申し送りは変えない）。
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
const headers = { 'Access-Control-Allow-Origin':'*', 'Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods':'POST, OPTIONS', 'Content-Type':'application/json', 'Cache-Control':'no-store' };
const json = (status:number, body:unknown) => new Response(JSON.stringify(body),{status,headers});
class RequestError extends Error { constructor(readonly status:number,message:string){super(message);} }
const UUID=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const AUCTION_ID=/^[a-z]\d{9,11}$/;

// ページのデータでは、商品ごとに "auctionId":"商品ID" のあとに送料の設定 "shippingUlt":{…"shippingInputCode":"…"} が続く。
// その商品IDから次の商品IDまでの区切りの中の送料の設定だけを読む（invoice-receipt-ai-check と同じ読み方）。
// 値が全部同じで、意味の分かる値（arrival＝着払い、now・later＝着払いではない）のときだけ返す。
const KNOWN_SHIPPING=new Set(['arrival','now','later']);
export function auctionShippingCode(html:string,id:string):string|null {
 const marks=[...html.matchAll(/"auctionId"\s*:\s*"([a-z]\d{9,11})"/g)];
 const codes=new Set<string>();
 marks.forEach((mark,index)=>{
  if(mark[1]!==id)return;
  const segment=html.slice(mark.index!,marks[index+1]?.index??mark.index!+30000);
  const code=/"shippingUlt"\s*:\s*\{[^{}]*"shippingInputCode"\s*:\s*"([a-z_]+)"/.exec(segment)?.[1];
  if(code)codes.add(code);
 });
 if(codes.size!==1)return null;
 const code=[...codes][0];
 return KNOWN_SHIPPING.has(code)?code:null;
}
const MAX_AUCTION_PAGE=2*1024*1024;
async function readLimited(response:Response,limit:number):Promise<string|null>{
 const reader=response.body?.getReader();if(!reader)return null;
 const chunks:Uint8Array[]=[];let size=0;
 while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>limit){await reader.cancel();return null;}chunks.push(value);}
 const all=new Uint8Array(size);let offset=0;for(const chunk of chunks){all.set(chunk,offset);offset+=chunk.length;}
 return new TextDecoder().decode(all);
}
// 開くのは決まった場所（auctions.yahoo.co.jp）の、形の正しい商品IDのページだけ。転送は追わない。8秒・2MBまで。
export async function readAuctionShipping(fetcher:typeof fetch,id:string):Promise<string|null>{
 if(!AUCTION_ID.test(id))return null;
 try{
  const response=await fetcher(`https://auctions.yahoo.co.jp/jp/auction/${id}`,{headers:{'User-Agent':'Mozilla/5.0','Accept-Language':'ja'},signal:AbortSignal.timeout(8000),redirect:'manual'});
  if(response.status!==200){await response.body?.cancel();return null;}
  const html=await readLimited(response,MAX_AUCTION_PAGE);
  return html?auctionShippingCode(html,id):null;
 }catch{return null;}
}

export async function handler(req:Request, fetcher:typeof fetch=fetch):Promise<Response>{
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
 if(req.method!=='POST')return json(405,{error:'POSTのみ利用できます。'});
 try{
  const authorization=req.headers.get('authorization')??'';
  if(!/^Bearer\s+\S+$/i.test(authorization))throw new RequestError(401,'ログインが必要です。');
  const url=Deno.env.get('SUPABASE_URL')!;
  const user=createClient(url,Deno.env.get('SUPABASE_ANON_KEY')!,{global:{headers:{Authorization:authorization}},auth:{persistSession:false,autoRefreshToken:false}});
  const {data:auth,error:authError}=await user.auth.getUser(authorization.replace(/^Bearer\s+/i,''));
  if(authError||!auth.user)throw new RequestError(401,'ログインが無効です。');
  const raw=await req.text();
  if(raw.length>2000)throw new RequestError(400,'入力が長すぎます。');
  let input;try{input=JSON.parse(raw);}catch{throw new RequestError(400,'入力形式が不正です。');}
  const draftId=typeof input?.draftId==='string'?input.draftId:'';
  if(!UUID.test(draftId))throw new RequestError(400,'仕入れリストのIDが不正です。');
  const service=createClient(url,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false,autoRefreshToken:false},db:{schema:'app'}});
  // 仕入れ登録を使える人（管理者・仕入れ担当）だけ
  const {data:profile}=await service.from('profiles').select('staff_id').eq('user_id',auth.user.id).maybeSingle();
  const {data:staff}=profile?await service.from('staff').select('role,is_active').eq('id',profile.staff_id).maybeSingle():{data:null};
  if(!staff?.is_active||!['admin','purchaser'].includes(staff.role))throw new RequestError(403,'仕入れ登録を使える担当者だけが使えます。');
  const {data:draft,error:draftError}=await service.from('marketplace_purchase_drafts').select('id,marketplace,marketplace_item_id,shipping_input').eq('id',draftId).maybeSingle();
  if(draftError)throw new RequestError(500,'仕入れリストを読めませんでした。');
  if(!draft)throw new RequestError(404,'仕入れリストの行が見つかりません。');
  if(draft.marketplace!=='ヤフオク'||!AUCTION_ID.test(String(draft.marketplace_item_id??'')))return json(200,{shipping:null,cod:null});
  if(draft.shipping_input)return json(200,{shipping:draft.shipping_input,cod:draft.shipping_input==='arrival',cached:true});
  const shipping=await readAuctionShipping(fetcher,draft.marketplace_item_id);
  if(shipping){
   const {error:saveError}=await service.from('marketplace_purchase_drafts').update({shipping_input:shipping,shipping_checked_at:new Date().toISOString()}).eq('id',draftId).is('shipping_input',null);
   if(saveError)console.error('purchase-draft-shipping: save failed',saveError.message);
  }
  return json(200,{shipping,cod:shipping===null?null:shipping==='arrival'});
 }catch(e){
  const status=e instanceof RequestError?e.status:500;
  if(status===500)console.error('purchase-draft-shipping',e instanceof Error?e.message:e);
  return json(status,{error:e instanceof RequestError?e.message:'送料の設定を確認できませんでした。'});
 }
}
if(import.meta.main)Deno.serve(req=>handler(req));
