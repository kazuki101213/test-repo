// 一時的な読み取り専用の確認機能（2026-11-28）。管理者だけが使える。Amazonにもデータベースにも書き込まない。
// 2026-12-02：本番（v3、verify_jwt=true）にだけあったため、本番の中身をそのままリポジトリへ保存した。
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { amazonCredentials } from '../_shared/amazonAccounts.ts';
const marketplace='A1VC38T7YXB528',endpoint='https://sellingpartnerapi-fe.amazon.com';
const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type','Access-Control-Allow-Methods':'POST, OPTIONS','Content-Type':'application/json','Cache-Control':'no-store'};
const enc=encodeURIComponent;
Deno.serve(async req=>{
 const respond=(s:number,b:unknown)=>new Response(JSON.stringify(b),{status:s,headers});
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
 try{
  const authorization=req.headers.get('authorization')??'';
  const sb=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_ANON_KEY')!,{global:{headers:{Authorization:authorization}},auth:{persistSession:false},db:{schema:'app'}});
  const {data:user}=await sb.auth.getUser(authorization.replace(/^Bearer\s+/i,''));
  const {data:admin}=await sb.rpc('is_admin');
  if(!user?.user||admin!==true)return respond(403,{error:'管理者のみ'});
  const body=await req.json().catch(()=>({}));
  if(typeof body.planId!=='string'||!/^[0-9a-f-]{36}$/.test(body.planId))return respond(400,{error:'planId'});
  const svc=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false},db:{schema:'app'}});
  const {data:plan,error}=await svc.from('fba_inbound_plans').select('id,account,amazon_id,work,fba_inbound_items(sku)').eq('id',body.planId).single();
  if(error||!plan?.amazon_id)return respond(404,{error:'plan'});
  const c=amazonCredentials(plan.account==='FBA2'?'amazon-2':'amazon-1');
  const lwa=await fetch('https://api.amazon.com/auth/o2/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',client_id:c.clientId,client_secret:c.clientSecret,refresh_token:c.refreshToken})});
  const token=(await lwa.json()).access_token;
  const get=async(path:string,params:Record<string,string>={})=>{const r=await fetch(endpoint+path+(Object.keys(params).length?'?'+new URLSearchParams(params):''),{headers:{'x-amz-access-token':token,'user-agent':'BussanAdmin/1.0'},signal:AbortSignal.timeout(15000)});return{status:r.status,body:await r.json().catch(()=>null)};};
  const out:Record<string,unknown>={};
  if(Array.isArray(body.orderIds)){
   const res:any[]=[];
   for(const id of body.orderIds.filter((x:unknown)=>typeof x==='string'&&/^\d{3}-\d{7}-\d{7}$/.test(x as string)).slice(0,10)){
    const r=await get('/orders/2026-01-01/orders/'+enc(id),{includedData:'PROCEEDS'});const o=r.body?.order;
    res.push({id,status:r.status,orderId:o?.orderId,createdTime:o?.createdTime,marketplace:o?.salesChannel?.marketplaceId,items:(o?.orderItems??[]).map((i:any)=>({sku:i.product?.sellerSku,asin:i.product?.asin,qty:i.quantityOrdered,unit:i.product?.price?.unitPrice}))});
   }
   return respond(200,{orders:res});
  }
  const planPath='/inbound/fba/2024-03-20/inboundPlans/'+enc(plan.amazon_id);
  const p=await get(planPath);out.plan={status:p.status,planStatus:p.body?.status,createdAt:p.body?.createdAt,lastUpdatedAt:p.body?.lastUpdatedAt,shipments:p.body?.shipments};
  const pi=await get(planPath+'/items',{pageSize:'100'});out.planItems=pi.body?.items?.map((i:any)=>({msku:i.msku,fnsku:i.fnsku,quantity:i.quantity}))??pi;
  for(const sh of plan.work?.shipments??[]){
   const s=await get(planPath+'/shipments/'+enc(sh.id));out['shipment_'+sh.id]={status:s.body?.status,confirmationId:s.body?.shipmentConfirmationId,destination:s.body?.destination?.warehouseId,tracking:s.body?.trackingDetails};
   const si=await get(planPath+'/shipments/'+enc(sh.id)+'/items',{pageSize:'100'});out['shipmentItems_'+sh.id]=si.body?.items?.map((i:any)=>({msku:i.msku,fnsku:i.fnsku,quantity:i.quantity}))??si;
   const bx=await get(planPath+'/shipments/'+enc(sh.id)+'/boxes',{pageSize:'100'});out['boxes_'+sh.id]=bx.body?.boxes?.map((b:any)=>({boxId:b.boxId,items:b.items?.map((i:any)=>({msku:i.msku,quantity:i.quantity}))}))??bx;
   if(sh.confirmationId){
    const v0=await get('/fba/inbound/v0/shipments/'+enc(sh.confirmationId)+'/items',{MarketplaceId:marketplace});out['v0Items_'+sh.confirmationId]=v0.body?.payload?.ItemData??v0;
    const v0s=await get('/fba/inbound/v0/shipments',{MarketplaceId:marketplace,QueryType:'SHIPMENT',ShipmentIdList:sh.confirmationId});out['v0Shipment_'+sh.confirmationId]=v0s.body?.payload?.ShipmentData?.map((d:any)=>({ShipmentStatus:d.ShipmentStatus,ShipmentName:d.ShipmentName,DestinationFulfillmentCenterId:d.DestinationFulfillmentCenterId,BoxContentsSource:d.BoxContentsSource}))??v0s;
   }
  }
  const skus=(plan.fba_inbound_items??[]).map((i:any)=>i.sku);
  const inv=await get('/fba/inventory/v1/summaries',{granularityType:'Marketplace',granularityId:marketplace,marketplaceIds:marketplace,sellerSkus:skus.join(','),details:'true'});
  out.inventory=inv.body?.payload?.inventorySummaries?.map((v:any)=>({sku:v.sellerSku,fnsku:v.fnSku,total:v.totalQuantity,details:v.inventoryDetails,lastUpdatedTime:v.lastUpdatedTime}))??inv;
  return respond(200,out);
 }catch(e){return respond(500,{error:String((e as Error).message).slice(0,200)});}
});
