import {switchToSelf} from './index.ts';
Deno.test('FBA item that cannot be sent to FBA switches to self-fulfilled on Amazon and in the app',async()=>{
 const id='0e70f1ea-e6ce-4008-b99a-a455d2e6b8b9',sku='2558-AALL-20261129-960',asin='B00YQO2Q3K';
 const run=async(opts:{reserved?:boolean,fbaQty?:number,status?:string,channel?:string,remoteAsin?:string|null,already?:boolean,mixed?:boolean,zero?:boolean,patchFails?:boolean}={})=>{
  const calls:any[]=[];
  const item={id,sku,asin,status:opts.status??'商品登録前',sales_channel:opts.channel??'FBA2'};
  const query=(table:string)=>{const q:any={select:()=>q,eq:()=>q,is:()=>q,limit:async()=>({data:table==='fba_inbound_items'&&opts.reserved?[{plan_id:'p'}]:[],error:null}),single:async()=>({data:item,error:null})};return q;};
  const svc={from:query,rpc:async(name:string,args:any)=>{calls.push([name,args]);return{data:true,error:null};}};
  const api={inspectFba:async()=>({httpStatus:200,rows:opts.fbaQty?[{sku,totalQuantity:opts.fbaQty}]:[]}),
   get:async()=>opts.remoteAsin===null?null:{summaries:[{marketplaceId:'A1VC38T7YXB528',asin:opts.remoteAsin??asin,productType:'BLU_RAY_PLAYER'}],attributes:{fulfillment_availability:opts.zero?[{fulfillment_channel_code:'DEFAULT',quantity:0}]:opts.mixed?[{fulfillment_channel_code:'AMAZON_JP'},{fulfillment_channel_code:'DEFAULT',quantity:1}]:[opts.already?{fulfillment_channel_code:'DEFAULT',quantity:1}:{fulfillment_channel_code:'AMAZON_JP'}]}},
   patch:async(s:string,body:any)=>{calls.push(['patch',s,body]);if(opts.patchFails)throw new Error('timeout');return{status:'ACCEPTED',issues:[]};}};
  try{return{result:await switchToSelf(svc,{itemId:id,expectedSku:sku},async(account)=>{calls.push(['account',account]);return api;}),calls};}
  catch(e){return{error:(e as Error).message,calls};}
 };
 const ok=await run();
 if(ok.error)throw new Error(ok.error);
 const add={op:'replace',path:'/attributes/fulfillment_availability',value:[{fulfillment_channel_code:'DEFAULT',quantity:1}]},remove={op:'delete',path:'/attributes/fulfillment_availability',value:[{fulfillment_channel_code:'AMAZON_JP'}]};
 const sent=ok.calls.filter(c=>c[0]==='patch').map(c=>JSON.stringify(c[2]));
 if(JSON.stringify(sent)!==JSON.stringify([JSON.stringify({productType:'BLU_RAY_PLAYER',patches:[add]}),JSON.stringify({productType:'BLU_RAY_PLAYER',patches:[remove]})]))throw new Error('patch order '+JSON.stringify(sent));
 if(JSON.stringify(ok.calls.find(c=>c[0]==='switch_item_to_self_shipping')?.[1])!==JSON.stringify({p_item:id,p_sku:sku,p_from:'FBA2',p_to:'自己発送2'}))throw new Error('rpc');
 if(ok.calls.find(c=>c[0]==='account')?.[1]!=='amazon-2')throw new Error('account');
 for(const [opts,text] of [[{reserved:true},'FBA納品に入っています'],[{fbaQty:1},'FBA在庫に入っている'],[{status:'出品中'},'出品前のFBA'],[{channel:'メルカリ'},'出品前のFBA'],[{remoteAsin:'B000000000'},'ASIN']] as const){
  const r=await run(opts as any);
  if(!r.error?.includes(text))throw new Error('expected '+text+' got '+r.error);
  if(r.calls.some(c=>c[0]==='patch'||c[0]==='switch_item_to_self_shipping'))throw new Error('no change on refusal '+text);
 }
 // 前回 replace だけ送って FBA と自己発送が両方残った状態は、まだ切り替わっていないので送り直す。
 const mixed=await run({mixed:true});
 const mixedSent=mixed.calls.filter(c=>c[0]==='patch').map(c=>JSON.stringify(c[2].patches));
 if(mixed.error||JSON.stringify(mixedSent)!==JSON.stringify([JSON.stringify([remove])]))throw new Error('FBA and self-fulfilled both present: only remove FBA '+JSON.stringify(mixedSent));
 // 自己発送はあるが在庫0なら、在庫1を入れ直してからFBAを消す。
 const zero=await run({zero:true});
 if(zero.error||zero.calls.filter(c=>c[0]==='patch').length!==2)throw new Error('self with quantity 0 must be set to 1');
 const again=await run({already:true});
 if(again.error||again.calls.some(c=>c[0]==='patch')||!again.calls.some(c=>c[0]==='switch_item_to_self_shipping'))throw new Error('a retry after Amazon already switched only updates the app');
 const lost=await run({patchFails:true});
 if(!lost.error?.includes('もう一度')||lost.calls.some(c=>c[0]==='switch_item_to_self_shipping'))throw new Error('an unknown Amazon result leaves the app unchanged');
 const none=await run({remoteAsin:null});
 if(none.error||none.calls.some(c=>c[0]==='patch')||!none.calls.some(c=>c[0]==='switch_item_to_self_shipping'))throw new Error('no remote listing switches only the app');
});
Deno.test('a malformed operation token is refused before touching the database or Amazon',async()=>{
 const {handler}=await import('./index.ts');
 const res=await handler(new Request('http://x',{method:'POST',headers:{'x-amazon-cron-token':'not-a-token'},body:'{}'}));
 if(res.status!==401)throw new Error('status '+res.status);
 const noAuth=await handler(new Request('http://x',{method:'POST',body:'{}'}));
 if(noAuth.status!==401)throw new Error('no auth status '+noAuth.status);
});
Deno.test('the operation token path switches only when the token is verified',async()=>{
 const {switchWithToken}=await import('./index.ts');
 const good='a'.repeat(64);
 for(const [rpc,ok] of [[{data:true,error:null},true],[{data:false,error:null},false],[{data:null,error:{message:'x'}},false]] as const){
  let ran=0;const svc={rpc:async(name:string,args:any)=>{if(name!=='verify_amazon_cron_token'||args.p_token!==good)throw new Error('rpc');return rpc;}};
  const r=await switchWithToken(svc,good,{itemId:'x'},async()=>{ran++;return{switched:true};}).then(()=>'ok',(e:Error)=>e.message);
  if(ok?(r!=='ok'||ran!==1):(r==='ok'||ran!==0))throw new Error('token '+JSON.stringify(rpc)+' '+r+' ran='+ran);
 }
});
