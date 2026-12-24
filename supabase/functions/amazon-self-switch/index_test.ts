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
const fbaNote='《同梱物》\n●【 本体 】になります。\n\n《配送》\n●Amazonの配送センターより配送される為、【 送料無料 】24時間365日受注・出荷対応です。\n\n《最後に》\n●よろしくお願いします。';
const selfNote='《同梱物》\n●【 本体 】になります。\n\n《配送》\n●配送方法は出品ページをご確認ください。\n\n《最後に》\n●よろしくお願いします。';
Deno.test('the delivery section of the description becomes the self-shipping text',async()=>{
 const {selfShippingNote}=await import('./index.ts');
 if(selfShippingNote(fbaNote)!==selfNote)throw new Error(JSON.stringify(selfShippingNote(fbaNote)));
 if(selfShippingNote(selfNote)!==null||selfShippingNote(undefined)!==null||selfShippingNote('《同梱物》だけ')!==null)throw new Error('no change expected');
});
const fakeApi=(calls:any[],opts:{note?:string,fulfillment?:any[],asin?:string,status?:string,channel?:string}={})=>{
 const id='07669ab3-21ce-49a7-9cd8-b21d7ccb9a72',sku='2607-AAII-20261209-1280',asin='B076CBNM84';
 const item={id,sku,asin,status:opts.status??'商品登録前',sales_channel:opts.channel??'FBA2'};
 const q:any={select:()=>q,eq:()=>q,is:()=>q,limit:async()=>({data:[],error:null}),single:async()=>({data:item,error:null})};
 const svc={from:()=>q,rpc:async(name:string,args:any)=>{calls.push([name,args]);return{data:name==='apply_self_shipping_description'?2:true,error:null};}};
 const api={inspectFba:async()=>({httpStatus:200,rows:[]}),
  get:async()=>({summaries:[{marketplaceId:'A1VC38T7YXB528',asin:opts.asin??asin,productType:'VIDEO_DISC_PLAYER'}],attributes:{fulfillment_availability:opts.fulfillment??[{fulfillment_channel_code:'AMAZON_JP'}],...(opts.note===undefined?{}:{condition_note:[{value:opts.note,language_tag:'ja_JP',marketplace_id:'A1VC38T7YXB528'}]})}}),
  patch:async(_s:string,body:any)=>{calls.push(['patch',body.patches[0]]);return{status:'ACCEPTED',issues:[]};}};
 return{svc,input:{itemId:id,expectedSku:sku},connect:async()=>api};
};
Deno.test('switching also rewrites the FBA delivery text, and a retry only rewrites the text',async()=>{
 const {switchToSelf}=await import('./index.ts');
 const calls:any[]=[];const f=fakeApi(calls,{note:fbaNote});
 await switchToSelf(f.svc,f.input,f.connect);
 const patches=calls.filter(c=>c[0]==='patch').map(c=>c[1].path+':'+c[1].op);
 if(JSON.stringify(patches)!==JSON.stringify(['/attributes/fulfillment_availability:replace','/attributes/fulfillment_availability:delete','/attributes/condition_note:replace']))throw new Error(JSON.stringify(patches));
 if(calls.find(c=>c[1]?.path==='/attributes/condition_note')[1].value[0].value!==selfNote)throw new Error('note text');
 const again:any[]=[];const g=fakeApi(again,{note:fbaNote,fulfillment:[{fulfillment_channel_code:'DEFAULT',quantity:1}]});
 await switchToSelf(g.svc,g.input,g.connect);
 if(JSON.stringify(again.filter(c=>c[0]==='patch').map(c=>c[1].path))!==JSON.stringify(['/attributes/condition_note']))throw new Error('retry');
 const done:any[]=[];const h=fakeApi(done,{note:selfNote,fulfillment:[{fulfillment_channel_code:'DEFAULT',quantity:1}]});
 await switchToSelf(h.svc,h.input,h.connect);
 if(done.some(c=>c[0]==='patch'))throw new Error('nothing to send');
});
Deno.test('already switched items: only the description is fixed, and only for self-shipping items not yet sold',async()=>{
 const {fixSelfDescription}=await import('./index.ts');
 const calls:any[]=[];const f=fakeApi(calls,{note:fbaNote,channel:'自己発送2',fulfillment:[{fulfillment_channel_code:'DEFAULT',quantity:1}]});
 const r=await fixSelfDescription(f.svc,f.input,f.connect);
 if(r.amazon!=='patched'||JSON.stringify(calls.filter(c=>c[0]==='patch').map(c=>c[1].path))!==JSON.stringify(['/attributes/condition_note'])||!calls.some(c=>c[0]==='apply_self_shipping_description'))throw new Error(JSON.stringify(calls));
 for(const opts of [{channel:'FBA2'},{channel:'自己発送2',status:'販売済'},{channel:'自己発送2',asin:'B000000000'}]){
  const c2:any[]=[];const g=fakeApi(c2,{note:fbaNote,...opts});
  const res=await fixSelfDescription(g.svc,g.input,g.connect).then(()=>'ok',(e:Error)=>e.message);
  if(res==='ok'||c2.some(c=>c[0]==='patch'||c[0]==='apply_self_shipping_description'))throw new Error('refuse '+JSON.stringify(opts)+' '+res);
 }
});
Deno.test('only the FBA sentence changes; other text and other marketplaces stay as they are',async()=>{
 const {selfShippingNote,switchToSelf}=await import('./index.ts');
 const extra='《配送》\n●Amazonの配送センターより配送される為、【 送料無料 】24時間365日受注・出荷対応です。\n●土日もお問い合わせに対応します。\n\n《最後に》\nありがとうございました。';
 if(selfShippingNote(extra)!=='《配送》\n●配送方法は出品ページをご確認ください。\n●土日もお問い合わせに対応します。\n\n《最後に》\nありがとうございました。')throw new Error(JSON.stringify(selfShippingNote(extra)));
 const calls:any[]=[];const f=fakeApi(calls,{fulfillment:[{fulfillment_channel_code:'DEFAULT',quantity:1}]});
 const api=await f.connect();const get=api.get;
 api.get=async()=>{const r:any=await get();r.attributes.condition_note=[{value:'other',marketplace_id:'A1PA6795UKMFR9'},{value:fbaNote,language_tag:'ja_JP',marketplace_id:'A1VC38T7YXB528'}];return r;};
 await switchToSelf(f.svc,f.input,async()=>api);
 const sent=calls.find(c=>c[1]?.path==='/attributes/condition_note')?.[1].value;
 if(JSON.stringify(sent)!==JSON.stringify([{value:'other',marketplace_id:'A1PA6795UKMFR9'},{value:selfNote,language_tag:'ja_JP',marketplace_id:'A1VC38T7YXB528'}]))throw new Error(JSON.stringify(sent));
 const c2:any[]=[];const g=fakeApi(c2,{fulfillment:[{fulfillment_channel_code:'DEFAULT',quantity:1}]});const api2=await g.connect();const get2=api2.get;
 api2.get=async()=>{const r:any=await get2();r.attributes.condition_note=[{value:fbaNote,marketplace_id:'A1PA6795UKMFR9'}];return r;};
 await switchToSelf(g.svc,g.input,async()=>api2);
 if(c2.some(c=>c[0]==='patch'))throw new Error('no Japanese entry: leave it');
});
