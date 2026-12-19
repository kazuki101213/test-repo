import {recordRejection,photoSignatureKeys,signatureStore,amazonFetch,reconcilePending,apiErrors,hasRecordedCanonicalModel,handler,listingBody,catalogBatteryFacts,batteryFacts,asinSearch,suggestBattery,batteryDeclaration,withBattery,batteryMissing,savedBattery,verifiedListing,offerImages,verifiedImages,listingIssueMessage,inspectReceipt,effectivePrice,receiptPricePatch,repairReceiptPrice,reconcileReceipt,observedSelfListing,validateRegisteredOffer,revalidateAsinOffer,previewListing,sameReceiptContent,inheritedCatalogIssue,type ListingItem} from './index.ts';
import {photographSignature,samePhotograph,verifyAmazonPhotoCopies,prepareImageDecoder,validateJpegDimensions,amazonComparisonImageUrl} from '../_shared/amazonImageVerification.ts';
import jpeg from 'npm:jpeg-js@0.4.4';

Deno.test('self-fulfilled status requires the matching Japan SKU, ASIN, condition and purchase availability',()=>{
 const receipt={sku:'fixture',asin:'B012345678',item_condition:'非常に良い'};
 const summary={marketplaceId:'A1VC38T7YXB528',asin:receipt.asin,conditionType:'used_very_good',status:['BUYABLE']};
 const listing={sku:receipt.sku,summaries:[summary],fulfillmentAvailability:[{fulfillmentChannelCode:'DEFAULT',quantity:1}]};
 if(!observedSelfListing(listing,receipt))throw new Error('BUYABLE self-fulfilled listing did not match');
 for(const mismatch of [
  null,
  {...listing,sku:'other'},
  {...listing,summaries:[{...summary,asin:'other'}]},
  {...listing,summaries:[{...summary,conditionType:'used_good'}]},
  {...listing,summaries:[{...summary,marketplaceId:'elsewhere'}]},
  {...listing,summaries:[{...summary,status:['DISCOVERABLE']}]},
  {...listing,fulfillmentAvailability:[{fulfillmentChannelCode:'DEFAULT',quantity:0}]},
  {...listing,fulfillmentAvailability:[{fulfillmentChannelCode:'AMAZON_JP',quantity:1}]},
 ])if(observedSelfListing(mismatch,receipt))throw new Error('Ambiguous or unavailable listing matched');
});
const assert=(v:unknown,m='assertion failed')=>{if(!v)throw Error(m)};
const id='11111111-1111-4111-8111-111111111111',requestId='22222222-2222-4222-8222-222222222222',market='A1VC38T7YXB528';
const item=():ListingItem=>({id,sku:'100000-AAAA-20261106-35',asin:'B015INS3IE',condition:'非常に良い',description:'説明\\n本文',planned_price:400,sales_channel:'FBA2',status:'商品登録前',is_accessory:false,deliverer_id:'staff',purchased_at:'2026-10-01'});
const photoId='55555555-5555-4555-8555-555555555555',photoUrl='https://test.supabase.co/storage/v1/object/sign/item-photos/photo.jpg?token=test';
const listing=(i=item())=>({sku:i.sku,summaries:[{marketplaceId:market,productType:'HVAC_AIR_FILTER',asin:i.asin,conditionType:'used_very_good'}],offers:[{marketplaceId:market,offerType:'B2C',price:{currencyCode:'JPY',amount:i.planned_price}}],attributes:{...listingBody(i).attributes,...offerImages([photoUrl])},issues:[]});
Deno.test('Amazon recompressed and resized photographs verify by content, including legacy submitted order',async()=>{
 await prepareImageDecoder();
 const raster=(size:number,reverse=false)=>{const data=new Uint8Array(size*size*4);for(let y=0;y<size;y++)for(let x=0;x<size;x++){const k=(y*size+x)*4;data[k]=reverse?20:210;data[k+1]=x<size/2?40:150;data[k+2]=y<size/2?220:20;data[k+3]=255;}return{data,width:size,height:size};};
 const one=raster(192),two=raster(192,true);assert(!samePhotograph(photographSignature(one),photographSignature(two)));
 const bytes=new Map([['https://approved.example/a.jpg',jpeg.encode(one,95).data],['https://approved.example/b.jpg',jpeg.encode(two,95).data],['https://m.media-amazon.com/a.jpg',jpeg.encode(raster(96),50).data],['https://m.media-amazon.com/b.jpg',jpeg.encode(raster(96,true),50).data]]);
 const saved=globalThis.fetch;try{globalThis.fetch=(async(input:RequestInfo|URL)=>{const data=bytes.get(String(input));assert(data,'unexpected image request');return new Response(data as any,{headers:{'content-length':String(data!.length)}})})as typeof fetch;
  const images=offerImages(['https://approved.example/a.jpg','https://approved.example/b.jpg']),remote={attributes:{main_product_image_locator:[{marketplace_id:market,media_location:'https://m.media-amazon.com/b.jpg'}],other_product_image_locator_1:[{marketplace_id:market,media_location:'https://m.media-amazon.com/a.jpg'}]}};
  assert(!(await verifyAmazonPhotoCopies(remote,images)).verified);const result=await verifyAmazonPhotoCopies(remote,images,true);assert(result.verified&&result.order.join(',')==='1,0');
  remote.attributes.main_product_image_locator[0].media_location='https://untrusted.example/private';assert(!(await verifyAmazonPhotoCopies(remote,images,true)).verified);
 }finally{globalThis.fetch=saved;}
});
for(const mode of['alias','foreignAlias','missingRead','recover','recoverTimeout','concurrentRecovery','staleRecovery','changedPrice','noApproval','wrongSeller','foreignPhoto','failedReceipt','completeFailure','photoRepair','photoRepairTimeout','photoRepairStale','photoReadOnly','photoEarly','FBA','FBA1','FBA2'])Deno.test('durable reconciliation '+mode,async()=>{
 const current={...item(),sales_channel:mode.startsWith('FBA')?mode:'自己発送2'},r:any={request_id:requestId,item_id:id,requested_by:'fixture-user',sku:current.sku,asin:current.asin,price:400,item_condition:current.condition,sales_channel:current.sales_channel,description:current.description,work_completed_on:'2026-11-06',created_at:new Date(Date.now()-1200000).toISOString(),state:mode==='failedReceipt'?'failed':'accepted',seller_id:mode==='FBA'||mode==='FBA1'?'A1WI3OGPE43N2T':'A3E7BXJWH9TP11',photo_ids:mode==='foreignPhoto'?['66666666-6666-4666-8666-666666666666']:[photoId],recovery_count:0};
 if(mode==='alias'||mode==='foreignAlias')current.sku='100000-AAAA-20261106-34';if(mode==='changedPrice')current.planned_price=500;
 let puts=0,previews=0,reads=0,completes=0,itemReads=0,photoPatches=0;
 const remote=listing({...current,sku:r.sku,planned_price:400});
 if(mode.startsWith('photo')){delete remote.attributes.main_offer_image_locator;r.photo_submitted_at=new Date(Date.now()-(mode==='photoEarly'?0:1200000)).toISOString();}
 const api={sellerId:mode==='wrongSeller'?'wrong':r.seller_id,get:async(sku:string)=>{reads++;assert(sku===r.sku);return ['missingRead','recover','recoverTimeout','concurrentRecovery','staleRecovery'].includes(mode)&&!puts?null:mode==='recoverTimeout'?null:remote;},catalog:async()=>({asin:r.asin}),patchImages:async(sku:string,images:any,_remote:any,preview=false)=>{assert(sku===r.sku&&images.main_offer_image_locator);if(preview)return{status:'VALID'};assert(r.photo_submission_id?.startsWith('pending:'));photoPatches++;if(mode==='photoRepairTimeout'||mode==='photoRepairStale'&&photoPatches===1)throw Error('timeout');Object.assign(remote.attributes,images);return{status:'ACCEPTED',submissionId:'photos-only'};},put:async(sku:string,body:any,preview=false)=>{assert(sku===r.sku);assert(body.attributes.purchasable_offer[0].our_price[0].schedule[0].value_with_tax===400);if(preview){previews++;return{status:'VALID'}}assert(r.recovery_count===1,'reserve recovery before PUT');puts++;if(mode==='recoverTimeout')throw Error('timeout');return{status:'ACCEPTED',submissionId:'same-sku-recovery'};}};
 const svc:any={rpc:async(name:string)=>{if(name==='listing_photos_approved')return{data:mode!=='noApproval'};assert(name==='complete_verified_amazon_listing');completes++;assert(r.state==='verified'&&r.photos_verified_at);return mode==='completeFailure'?{error:{message:'db failed'}}:{};},storage:{from:()=>({createSignedUrls:async()=>({data:[{signedUrl:photoUrl}]})})},from(table:string){let update:any=null,where:any={};const q:any={select(){return q},eq(key:string,value:unknown){where[key]=value;return q},in(){return q},is(){return q},order(){return q},update(value:any){update=value;return q},maybeSingle:async()=>{if(update){if(mode==='concurrentRecovery'&&'recovery_count'in update)return{data:null};Object.assign(r,update);return{data:{request_id:requestId}};}if(table==='item_sku_aliases')return{data:{item_id:mode==='foreignAlias'?'someone-else':id}};return{data:r}},single:async()=>{itemReads++;return{data:{...current,...(mode==='staleRecovery'&&itemReads>1?{planned_price:500}:{})}}},then(resolve:any){if(table==='item_photos')return Promise.resolve({data:[{id:photoId,storage_path:'photo.jpg'}]}).then(resolve);if(update)Object.assign(r,update);return Promise.resolve({}).then(resolve)}};return q;}};
 const input={itemId:id,requestId,expectedSku:current.sku,expectedPrice:current.planned_price,recoverMissing:['recover','recoverTimeout','concurrentRecovery','staleRecovery'].includes(mode),repairPhotos:['photoRepair','photoRepairTimeout','photoRepairStale','photoEarly'].includes(mode)};
 let result:any;try{result=await reconcileReceipt(svc,input,async()=>api as any);}catch{assert(['foreignAlias','recoverTimeout','staleRecovery','changedPrice','noApproval','wrongSeller','foreignPhoto','failedReceipt','completeFailure','photoRepairTimeout','photoRepairStale'].includes(mode),'unexpected reconciliation failure '+mode);}
 if(mode==='alias'){assert(result.verified&&puts===0&&completes===1);assert(current.sku.endsWith('-34'),'preserve generated inventory SKU');assert(r.sku.endsWith('-35'),'keep registered Amazon SKU');}
 if(mode.startsWith('FBA')){assert(result.verified&&r.state==='verified'&&r.photos_verified_at);assert(completes===0&&puts===0&&photoPatches===0,'FBA registration must not complete inbound work or resubmit');assert(current.status==='商品登録前');assert(result.note.includes('FBA納品手続き'));}
 if(mode==='missingRead')assert(result.state==='retryable'&&puts===0&&previews===0);
 if(mode==='recover')assert(result.verified&&puts===1&&r.recovery_submission_id==='same-sku-recovery'&&completes===1);
 if(mode==='recoverTimeout'){await reconcileReceipt(svc,input,async()=>api as any);assert(puts===1&&r.recovery_count===1,'unknown result must not replay');}
 if(mode==='photoRepair'){assert(!result.verified&&photoPatches===1&&r.photo_submission_id==='photos-only');const next=await reconcileReceipt(svc,{...input,repairPhotos:false},async()=>api as any);assert(next.verified&&photoPatches===1&&completes===1);}
 if(mode==='photoRepairTimeout'){await reconcileReceipt(svc,input,async()=>api as any);assert(photoPatches===1,'unknown photo PATCH must not repeat');}
 // 2026-12-03：結果不明の写真の予約が30分を過ぎて残っていても、もう一度送って抜けられる。30分以内は送らない。
 if(mode==='photoRepairStale'){assert(r.photo_submission_id?.startsWith('pending:'));await reconcileReceipt(svc,input,async()=>api as any);assert(photoPatches===1,'within 30 minutes the unknown PATCH is not repeated');r.photo_submitted_at=new Date(Date.now()-1900000).toISOString();const again=await reconcileReceipt(svc,input,async()=>api as any);assert(photoPatches===2&&r.photo_submission_id==='photos-only'&&!again.verified,'stale reservation can be resent once');}
 if(mode==='photoReadOnly')assert(result.state==='retryable'&&photoPatches===0);
 if(mode==='photoEarly')assert(result.state==='accepted'&&photoPatches===0);
 if(['foreignAlias','changedPrice','noApproval','failedReceipt'].includes(mode))assert(reads===0);
 if(!['recover','recoverTimeout'].includes(mode))assert(puts===0);
});
Deno.test('in-stock FBM requires an effective B2C price; stored attributes alone cannot complete listing',()=>{
 const i={...item(),sales_channel:'自己発送2'},remote=listing(i);
 assert(verifiedListing(remote,i));
 for(const offers of[[],[{marketplaceId:market,offerType:'B2C',price:{currencyCode:'JPY',amount:0}}],[{marketplaceId:market,offerType:'B2B',price:{currencyCode:'JPY',amount:400}}]]){
  remote.offers=offers;assert(effectivePrice(remote)===null);assert(!verifiedListing(remote,i));
 }
 assert(verifiedListing({...listing(),offers:[]},item()),'FBA stock not received must not require a live offer');
});
Deno.test('Amazon Decimal strings verify whole-yen prices without accepting invalid or fractional amounts',()=>{
 const i={...item(),sales_channel:'自己発送2'},remote:any=listing(i);
 for(const raw of['400','400.0','400.00',400]){remote.offers[0].price.amount=raw;assert(effectivePrice(remote)===400);assert(verifiedListing(remote,i));}
 for(const raw of['0','0.0','400.5','4e2','400円','',null,'9007199254740993',Infinity]){remote.offers[0].price.amount=raw;assert(effectivePrice(remote)===null);assert(!verifiedListing(remote,i));}
});
Deno.test('photo verification accepts normalized product locator slots only for exact submitted source and order',()=>{
 const images=offerImages(['https://photos.example/one.jpg?a=1','https://photos.example/two.jpg']);
 const remote={attributes:Object.fromEntries(Object.entries(images).map(([key,value])=>[key.replace('_offer_','_product_'),value]))};
 assert(verifiedImages(remote,images));assert(!verifiedImages(remote,offerImages(['https://photos.example/two.jpg','https://photos.example/one.jpg'])));
 assert(!verifiedImages({summaries:[{mainImage:{link:'https://photos.example/one.jpg'}}]},images));
 assert(!verifiedImages(remote,offerImages(['https://photos.example/one.jpg'])),'unexpected trailing photo is not the selected set');
});
Deno.test('receipt price patch preserves business offers and price rules and uses actual product type',()=>{
 const remote=listing();Object.assign(remote.attributes.purchasable_offer[0],{minimum_seller_allowed_price:[{schedule:[{value_with_tax:300}]}],automated_pricing_merchandising_rule_plan:[{value:'rule'}]});
 (remote.attributes.purchasable_offer as any[]).push({audience:'B2B',marketplace_id:market,currency:'JPY',our_price:[{schedule:[{value_with_tax:380}]}]});
 const before=JSON.stringify(remote),patch=receiptPricePatch(remote,390);
 assert(patch.productType==='HVAC_AIR_FILTER');assert(patch.patches.length===1&&patch.patches[0].path==='/attributes/purchasable_offer');
 assert(patch.patches[0].value[0].our_price[0].schedule[0].value_with_tax===390);assert(patch.patches[0].value[1].our_price[0].schedule[0].value_with_tax===380);assert(patch.patches[0].value[0].minimum_seller_allowed_price[0].schedule[0].value_with_tax===300);assert(JSON.stringify(remote)===before);
 for(const price of[0,-1,1.5]){let rejected=false;try{receiptPricePatch(remote,price)}catch{rejected=true}assert(rejected);}
});
for(const mode of['accepted','timeout','concurrent','stale','wrongSku','failed','alreadyLive','feedAccepted','feedTimeout','feedEarly'])Deno.test('receipt price repair '+mode,async()=>{
 const current={...item(),sku:'100001-AAAA-20261106-34',sales_channel:'自己発送2',planned_price:390},r={request_id:requestId,item_id:id,sku:'100001-AAAA-20261106-40',asin:current.asin,price:390,item_condition:current.condition,sales_channel:current.sales_channel,seller_id:'A3E7BXJWH9TP11',state:mode==='failed'?'failed':'accepted',note:'original receipt'};
 if(mode.startsWith('feed'))r.note='Amazon価格補正:'+JSON.stringify({state:'accepted',startedAt:new Date(Date.now()-(mode==='feedEarly'?0:900000)).toISOString(),price:390,sku:r.sku,submissionId:'patch-1',previousNote:'original receipt'});
 let writes=0,previews=0,itemReads=0;const original=listing({...current,sku:r.sku});if(mode!=='alreadyLive')original.offers=[];
 const svc={from(table:string){let update:any=null,oldNote:any=undefined;const q:any={select(){return q},eq(k:string,v:unknown){if(k==='note')oldNote=v;return q},is(){return q},update(v:any){assert(table==='amazon_listing_submissions','must not mutate inventory');update=v;return q},maybeSingle:async()=>{if(update){if(mode==='concurrent'||oldNote!==r.note)return{data:null};r.note=update.note;return{data:{request_id:requestId}};}return{data:r}},single:async()=>({data:{...current,...(mode==='stale'&&++itemReads>1?{planned_price:500}:{})}}),then(resolve:any){if(update&&oldNote===r.note)r.note=update.note;return Promise.resolve({data:null}).then(resolve)}};return q;}};
 const api={sellerId:r.seller_id,get:async()=>original,submitPriceFeed:async(sku:string,payload:any)=>{assert(sku===r.sku&&payload.patches.length===1&&payload.patches[0].path==='/attributes/purchasable_offer');assert(JSON.parse(r.note.slice('Amazon価格補正:'.length)).feed.state==='sending');writes++;if(mode==='feedTimeout')throw Error('timeout');return{status:'ACCEPTED',feedId:'feed-1'};},patchPrice:async(sku:string,payload:any,preview=false)=>{assert(sku===r.sku&&sku!==current.sku);assert(payload.patches[0].value[0].our_price[0].schedule[0].value_with_tax===390);if(preview){previews++;return{status:'VALID'}}assert(!mode.startsWith('feed'),'feed fallback must not repeat a live PATCH');writes++;assert(r.note.startsWith('Amazon価格補正:'),'durable reservation before live write');if(mode==='timeout')throw Error('timeout');return{status:'ACCEPTED',submissionId:'repair-1'}}};
 const input={action:mode.startsWith('feed')?'repair-receipt-price-feed':'repair-receipt-price',itemId:id,requestId,expectedSku:mode==='wrongSku'?current.sku:r.sku,expectedCurrentSku:current.sku,expectedPrice:390};
 let result:any;try{result=await repairReceiptPrice(svc,input,async()=>api as any);}catch{assert(!['accepted','alreadyLive','feedAccepted'].includes(mode));}
 if(mode==='accepted'){assert(result.accepted&&!result.verified&&result.written);assert(writes===1);await repairReceiptPrice(svc,input,async()=>api as any);assert(writes===1&&previews===1,'retry must read only');}
 else if(['timeout','feedTimeout','feedAccepted'].includes(mode)){assert(writes===1);await repairReceiptPrice(svc,input,async()=>api as any);assert(writes===1);if(mode==='feedAccepted')assert(result.feedId==='feed-1'&&!result.verified);}
 else assert(writes===0);
 if(mode==='alreadyLive')assert(result.verified&&previews===0);
});
Deno.test('Internal inspection reads original receipt SKU and current SKU without writes or photo URLs',async()=>{
 const current={...item(),sku:'100001-AAAA-20261106-34'},receipt={request_id:requestId,item_id:id,sku:'100001-AAAA-20261106-40',asin:current.asin,price:390,item_condition:current.condition,sales_channel:'自己発送2',seller_id:'A3E7BXJWH9TP11',state:'accepted'};
 const svc={from(table:string){const query={select(){return query},eq(){return query},maybeSingle:()=>Promise.resolve({data:receipt}),single:()=>Promise.resolve({data:current})};assert(['items','amazon_listing_submissions'].includes(table));return query;}};
 const calls:string[]=[];const result=await inspectReceipt(svc,{action:'inspect-receipt',itemId:id,requestId},async()=>({sellerId:receipt.seller_id,get:async(sku:string)=>{calls.push(sku);return{...listing(current),sku};}}) as any);
 assert(calls.join(',')===[receipt.sku,current.sku].join(','));assert(result.receipt.price===390);assert(!JSON.stringify(result).includes('token=test'));
});
Deno.test('Internal inspection rejects cancelled receipt and wrong action before Amazon',async()=>{
 let calls=0;const svc={from(){const q={select(){return q},eq(){return q},maybeSingle:()=>Promise.resolve({data:{state:'failed'}})};return q;}};
 for(const action of['inspect-receipt','submit']){try{await inspectReceipt(svc,{action,itemId:id,requestId},async()=>{calls++;throw Error('must not connect')});throw Error('should reject');}catch(e){assert((e as Error).message!=='should reject');}}assert(calls===0);
});
Deno.test('private receipt actions reject missing or wrong dispatcher credentials before reading inventory',async()=>{
 const original=globalThis.fetch,keys=['SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY'],saved=keys.map(k=>Deno.env.get(k));let calls=0;
 try{
  Deno.env.set('SUPABASE_URL','https://test.supabase.co');Deno.env.set('SUPABASE_SERVICE_ROLE_KEY','test-service');
  globalThis.fetch=(async(input:RequestInfo|URL)=>{calls++;assert(String(input).includes('/rpc/delivery_push_config'));return new Response(JSON.stringify({delivery_push_dispatch_token:'private-dispatch'}),{headers:{'content-type':'application/json'}})}) as typeof fetch;
  for(const value of['','wrong']){const r=await handler(new Request('https://local',{method:'POST',headers:{'x-delivery-dispatch':value},body:JSON.stringify({action:'repair-receipt-price',itemId:id,requestId})}));assert(r.status===401);assert(!JSON.stringify(await r.json()).includes('private-dispatch'));}
  const r=await handler(new Request('https://local',{method:'POST',body:JSON.stringify({action:'repair-receipt-price',itemId:id,requestId})}));assert(r.status===401);assert(calls===2);
 }finally{globalThis.fetch=original;keys.forEach((k,i)=>saved[i]===undefined?Deno.env.delete(k):Deno.env.set(k,saved[i]!));}
});
Deno.test('offer uses selected seller/ASIN/price/condition and FBA has no invented quantity',()=>{const fba=listingBody(item());assert(fba.attributes.fulfillment_availability[0].fulfillment_channel_code==='AMAZON_JP');assert(!('quantity'in fba.attributes.fulfillment_availability[0]));assert(fba.attributes.purchasable_offer[0].our_price[0].schedule[0].value_with_tax===400);assert(fba.attributes.condition_note[0].value==='説明\n本文');const self=listingBody({...item(),sales_channel:'自己発送2'});assert(self.attributes.fulfillment_availability[0].quantity===1);assert(self.attributes.fulfillment_availability[0].fulfillment_channel_code==='DEFAULT')});
Deno.test('battery inclusion defaults to false on all channels and the Japanese catalog supplies cell composition',()=>{
 for(const sales_channel of ['FBA1','FBA2','自己発送1','自己発送2']){
  const fields=listingBody({...item(),sales_channel},{attributes:{batteries_included:[{value:true,marketplace_id:'ATVPDKIKX0DER'}]}}).attributes;
  assert(fields.batteries_included.length===1&&fields.batteries_included[0].value===false);
  assert(fields.batteries_included[0].marketplace_id===market);
  assert(!('batteries_required' in fields)&&!('supplier_declared_dg_hz_regulation' in fields));
 }
 const known=listingBody(item(),{attributes:{
  batteries_included:[{value:true,marketplace_id:market}],
  battery:[{marketplace_id:'ATVPDKIKX0DER',cell_composition:[{value:'lithium_ion'}]},
    {marketplace_id:market,cell_composition:[{value:'alkaline'}],weight:[{value:20}]}],
  batteries_required:[{value:false}],supplier_declared_dg_hz_regulation:[{value:'not_applicable'}],
 }}).attributes;
 assert(known.batteries_included[0].value===false);
 assert(JSON.stringify(known.battery)===JSON.stringify([{cell_composition:[{value:'alkaline'}],marketplace_id:market}]));
 assert(known.batteries_required[0].value===false);
 assert(known.supplier_declared_dg_hz_regulation[0].value==='not_applicable');
});
Deno.test('verification checks SKU, ASIN, price, condition, channel and asynchronous issues',()=>{for(const change of ['sku','asin','price','condition','fulfillment','error']){const x=listing();if(change==='sku')x.sku='wrong';if(change==='asin')x.summaries[0].asin='B000WRONG1';if(change==='price')x.attributes.purchasable_offer[0].our_price[0].schedule[0].value_with_tax=401;if(change==='condition')x.summaries[0].conditionType='new_new';if(change==='fulfillment')x.attributes.fulfillment_availability=[{fulfillment_channel_code:'DEFAULT'}];if(change==='error')(x.issues as any[]).push({severity:'ERROR',code:'123',message:'missing data'});assert(!verifiedListing(x,item()),change)}assert(verifiedListing(listing(),item()))});
for(const mode of ['anonymous','inactive','other','photo','invalidPrice','invalidDate','wrongSeller','previewRejected','getForbidden','conflict','pending','timeout','putRejected','asynchronousError','summaryPending','registered','verified','stale','completeFailed','changedSku','changedSkuPending','changedDetails','photoMissing','photoRejected','photoWaiting','foreignPhoto','packingPhoto','expectedPrice','expectedSku','resumeSummary','resumePhotos','resumeLivePrice','resumeReady','resumeMissing','resumeChanged','resumeVerified'])Deno.test(mode,async()=>{
 const savedFetch=globalThis.fetch,keys=['SUPABASE_URL','SUPABASE_ANON_KEY','SUPABASE_SERVICE_ROLE_KEY',...['AMAZON_','AMAZON_2_'].flatMap(p=>['LWA_CLIENT_ID','LWA_CLIENT_SECRET','LWA_REFRESH_TOKEN','SELLER_ID'].map(k=>p+k))],saved=keys.map(k=>Deno.env.get(k));
 let patches=0,preview=0,puts=0,complete=0,record:Record<string,any>|null=null,itemReads=0,external=0;const current=item();if(mode==='resumeLivePrice'||mode==='completeFailed')current.sales_channel='自己発送2';if(mode==='changedSku'||mode==='changedSkuPending'||mode==='changedDetails'){record={request_id:'33333333-3333-4333-8333-333333333333',item_id:id,sku:current.sku,asin:current.asin,sales_channel:current.sales_channel,account_id:'amazon-2',seller_id:'A3E7BXJWH9TP11',price:current.planned_price,item_condition:current.condition,description:current.description,work_completed_on:'2026-11-06',state:'accepted'};if(mode==='changedDetails')current.condition='良い';else{current.sku='100001-AAAA-20261106-35';current.sales_channel='自己発送2';}}if(mode==='invalidPrice')current.planned_price=0;if(mode.startsWith('resume')&&mode!=='resumeMissing'){record={request_id:requestId,item_id:id,sku:current.sku,asin:current.asin,sales_channel:current.sales_channel,account_id:'amazon-2',seller_id:'A3E7BXJWH9TP11',price:current.planned_price,item_condition:current.condition,description:current.description,work_completed_on:'2026-11-06',state:mode==='resumeVerified'?'verified':'accepted'};if(mode==='resumeChanged')current.planned_price=500;if(mode==='resumeVerified')current.status='出品中';}
 const json=(data:unknown,status=200)=>Promise.resolve(new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}}));
 try{
 Deno.env.set('SUPABASE_URL','https://test.supabase.co');Deno.env.set('SUPABASE_ANON_KEY','anon');Deno.env.set('SUPABASE_SERVICE_ROLE_KEY','service');for(const p of ['AMAZON_','AMAZON_2_'])for(const f of ['LWA_CLIENT_ID','LWA_CLIENT_SECRET','LWA_REFRESH_TOKEN','SELLER_ID'])Deno.env.set(p+f,f==='SELLER_ID'?(p==='AMAZON_'?'A1WI3OGPE43N2T':mode==='wrongSeller'?'A1WI3OGPE43N2T':'A3E7BXJWH9TP11'):'secret-value');
 globalThis.fetch=((input:RequestInfo|URL,init?:RequestInit)=>{const url=String(input),method=init?.method??'GET';
 if(url.includes('/auth/v1/user'))return json({id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',aud:'authenticated'});
 if(url.includes('/rpc/current_staff_id'))return json(mode==='other'?'someone':'staff');
 if(url.includes('/rpc/is_admin'))return json(false);
 if(url.includes('/rest/v1/staff'))return json({is_active:mode!=='inactive'});
 if(url.includes('/rest/v1/items')){itemReads++;return json({...current,...(mode==='stale'&&itemReads>1?{planned_price:500}:{})})}
 if(url.includes('/functions/v1/delivery-photo-drive'))return json({photos:[{id:photoId}]});
 if(url.includes('/rest/v1/item_photos'))return json([{id:photoId,storage_path:'photo.jpg',photo_kind:mode==='packingPhoto'?'packing':'product'}]);
 if(url.includes('/storage/v1/object/sign/'))return json([{path:'photo.jpg',signedURL:photoUrl.replace('https://test.supabase.co/storage/v1','')}]);
 if(url.includes('/rpc/listing_photos_approved'))return json(mode!=='photo');
 if(url.includes('/rest/v1/amazon_listing_submissions')){
  if(method==='POST'){assert(new Headers(init?.headers).get('authorization')==='Bearer service','only service records evidence');record=JSON.parse(String(init?.body));return json(record,201)}
  if(method==='PATCH'){assert(new Headers(init?.headers).get('authorization')==='Bearer service');Object.assign(record!,JSON.parse(String(init?.body)));return json(url.includes('select=request_id')?{request_id:record!.request_id}:null)}
  if(url.includes('request_id=eq.'))return json(record&&decodeURIComponent(url).includes('request_id=eq.'+record.request_id)?record:null);
  return json(record&&['submitting','accepted','uncertain'].includes(record.state)?[record]:[]);
 }
 if(url.includes('/rpc/complete_verified_amazon_listing')){if(mode==='changedSku')assert(JSON.parse(String(init?.body)).p_request_id===requestId,'old SKU proof must not complete current SKU');complete++;assert((record as Record<string,any>|null)?.state==='verified','never complete before verification');return mode==='completeFailed'?json({message:'failure',code:'42501'},403):json(null)}
 if(url.includes('/auth/o2/token'))return json({access_token:'test-token'});
 if(url.includes('/catalog/2022-04-01/items/'))return json({asin:current.asin,attributes:{batteries_required:[{value:false,marketplace_id:market}],supplier_declared_dg_hz_regulation:[{value:'not_applicable',marketplace_id:market}]}});
 external++;if((mode==='changedSku'||mode==='changedSkuPending'||mode==='changedDetails')&&url.includes(encodeURIComponent(item().sku)+'?')){const previous=listing(item());if(mode==='changedSkuPending')previous.summaries=[];return json(previous);}
 assert(url.includes('/items/A3E7BXJWH9TP11/'),'must use Amazon2');
 if(method==='PATCH'){const data=JSON.parse(String(init?.body));assert(data.productType==='HVAC_AIR_FILTER','photo patches use the actual SKU product type');assert(data.patches.every((p:any)=>/^\/attributes\/(main|other)_offer_image_locator/.test(p.path)),'patch photos only');if(url.includes('VALIDATION_PREVIEW'))return json({status:'VALID'});patches++;return json(mode==='photoRejected'?{status:'INVALID',issues:[{severity:'ERROR',code:'IMAGE',message:'写真確認'}]}:{status:'ACCEPTED'});}
 if(method==='PUT'){
  const submitted=JSON.parse(String(init?.body));
  assert(submitted.attributes.batteries_included[0].value===false,'battery inclusion must be sent in both the preview and live PUT');
  assert(submitted.attributes.batteries_included[0].marketplace_id===market);
  if(url.includes('VALIDATION_PREVIEW')){preview++;return json(mode==='previewRejected'?{status:'INVALID',issues:[{severity:'ERROR',code:'8541',message:'ASIN確認'}]}:{status:'VALID',issues:[]})}
  assert(submitted.attributes.batteries_required[0].value===false);assert(submitted.attributes.supplier_declared_dg_hz_regulation[0].value==='not_applicable');
  puts++; if(mode==='timeout')throw new DOMException('Timeout','TimeoutError');return json(mode==='putRejected'?{status:'INVALID',issues:[{severity:'ERROR',code:'X',message:'内容確認'}]}:{status:'ACCEPTED',submissionId:'submission-1',issues:[]});
 }
 if(['resumeSummary','resumePhotos','resumeLivePrice','resumeReady','resumeVerified'].includes(mode)){const x=listing(current);if(mode==='resumeSummary')x.summaries=[];if(mode==='resumePhotos')delete x.attributes.main_offer_image_locator;if(mode==='resumeLivePrice')x.offers=[];return json(x)}
 if(mode==='getForbidden')return json({errors:[{code:'Unauthorized',message:'secret-value'}]},403);
 if(mode==='conflict'){const x=listing();x.summaries[0].asin='B000WRONG1';return json(x)}
 if(['photoMissing','photoRejected','photoWaiting'].includes(mode)){const x=listing();if(!patches||mode==='photoWaiting')delete x.attributes.main_offer_image_locator;return json(x)}
 if(mode==='registered'||puts&&['verified','asynchronousError','summaryPending','completeFailed','changedSku','changedSkuPending'].includes(mode)){const x=listing(current);if(mode==='summaryPending')x.summaries=[];if(mode==='asynchronousError')(x.issues as any[]).push({severity:'ERROR',code:'E',message:'設定確認'});return json(x)}
 return json({errors:[{code:'NOT_FOUND'}]},404);
 })as typeof fetch;
 const run=()=>handler(new Request('https://local',{method:'POST',headers:mode==='anonymous'?{}:{Authorization:'Bearer session'},body:JSON.stringify({action:mode.startsWith('resume')?'resume':'submit',itemId:id,requestId,expectedPrice:mode==='expectedPrice'?401:undefined,expectedSku:mode==='expectedSku'?'changed':undefined,photoIds:[mode==='foreignPhoto'?'66666666-6666-4666-8666-666666666666':photoId],workCompletedOn:mode==='invalidDate'?'2099-01-01':'2026-11-06'})}));
 const response=await run(),data=await response.json();assert(!JSON.stringify(data).includes('secret-value'),'credentials must not leak');
 if(['verified','registered','resumeReady','resumeVerified'].includes(mode)){assert(response.ok,JSON.stringify(data));assert(data.verified);assert(complete===(current.sales_channel?.startsWith('FBA')?0:1));if(current.sales_channel?.startsWith('FBA'))assert(data.note.includes('FBA納品手続き'));assert(puts===(['registered','photoMissing','resumeReady','resumeVerified'].includes(mode)?0:1))}
 else if(['pending','summaryPending','photoMissing','photoWaiting','resumeSummary','resumePhotos','resumeLivePrice'].includes(mode)){assert(response.ok);assert(!data.verified);assert(complete===0);assert((record as Record<string,any>|null)?.state==='accepted')}
 else{assert(response.status>=400,mode+' should fail '+JSON.stringify(data));assert(complete===(mode==='completeFailed'?1:0));}
 if(mode.startsWith('resume')){assert(puts===0&&patches===0,'resume must never PUT or PATCH an Amazon listing');if(response.ok&&!data.verified)assert(data.requestId===requestId,'resume receipt identity');}
 if(mode==='photoWaiting'){const again=await run();assert(again.ok);assert(patches===1,'pending photo ingestion must not PATCH again');assert(complete===0);}
 if(mode==='photoMissing'){assert(patches===1);assert(puts===0);const again=await run();assert(again.ok);assert((await again.json()).verified);assert(patches===1);assert(complete===(current.sales_channel?.startsWith('FBA')?0:1));}
 if(mode==='timeout'){assert((record as Record<string,any>|null)?.state==='uncertain');const again=await run();assert(again.ok);assert(puts===1,'unknown writes must not be duplicated');assert(complete===0)}
 if(mode==='changedDetails'||mode==='changedSku'){assert(record?.state==='accepted');assert(puts===0);assert(data.error.includes('変更'));} if(['anonymous','inactive','other','invalidPrice'].includes(mode))assert(external===0);
 if(['previewRejected','photo','invalidDate','conflict','stale','getForbidden','foreignPhoto','packingPhoto','expectedPrice','expectedSku','resumeMissing','resumeChanged'].includes(mode))assert(puts===0,'unsafe live PUT');
 }finally{globalThis.fetch=savedFetch;keys.forEach((k,i)=>saved[i]===undefined?Deno.env.delete(k):Deno.env.set(k,saved[i]!))}
});


Deno.test('offer photo order uses SKU image slots and ignores expiring signatures for comparisons',()=>{const images=offerImages(['https://photos.example/first.jpg?a=1','https://photos.example/second.jpg']);assert(images.main_offer_image_locator[0].media_location.includes('first'));assert(images.other_offer_image_locator_1[0].media_location.includes('second'));assert(verifiedImages({attributes:offerImages(['https://photos.example/first.jpg?a=2','https://photos.example/second.jpg'])},images));assert(!verifiedImages({attributes:offerImages(['https://photos.example/second.jpg','https://photos.example/first.jpg'])},images));});

Deno.test('Amazon catalog markup issue identifies the attribute without recommending a resubmission',()=>{
 const report={severity:'ERROR',code:'100339',message:'noncompliant markup',attributeNames:['product_accolade']};
 const body=listingBody(item());
 assert(!('product_accolade' in body.attributes),'Offer payload must not contribute accolades');
 const remote={issues:[report],attributes:body.attributes};
 const message=listingIssueMessage(remote,'B07WZK3RJR');
 assert(message.includes('product_accolade')&&message.includes('B07WZK3RJR')&&!message.includes('再送'));
 const offerIssue={...remote,issues:[{...report,attributeNames:['condition_note']}]};
 assert(listingIssueMessage(offerIssue,'B07WZK3RJR')==='100339：noncompliant markup');
 const existingContribution={...remote,attributes:{...body.attributes,product_accolade:[{value:'old'}]}};
 assert(listingIssueMessage(existingContribution,'B07WZK3RJR')==='100339：noncompliant markup');
});


Deno.test('catalog-only variation and model errors need a valid offer preview and do not change catalog attributes',async()=>{
 for(const [code,name] of [['90244','variation_theme'],['100095','model_name'],['100095','customer_package_type'],['100339','product_accolade'],
  // 2026-12-03：許可リストをやめた。初めて見る番号・項目でも、送っていない項目なら同じ扱い。
  ['90244','model_number'],['90244','customer_package_type'],['100339','variation_theme'],['99999','item_name'],['8572','color']]){
  const original:any={...listing(),issues:[{code,severity:'ERROR',attributeNames:[name],message:'catalog metadata'}]};
  original.summaries[0].status=['DISCOVERABLE'];
  const before=JSON.stringify(original);
  let previews=0;
  const result=await validateRegisteredOffer(original,item(),{put:async(sku,body,preview)=>{
   assert(preview===true&&sku===item().sku,'only validate the existing SKU');
   assert(body.requirements==='LISTING_OFFER_ONLY');
   assert(!Object.hasOwn(body.attributes,name),'do not invent product metadata');
   assert(body.attributes.purchasable_offer[0].our_price[0].schedule[0].value_with_tax===400);
   previews++;return{status:'VALID',sku};
  }});
  assert(previews===1&&result&&verifiedListing(result,item()));
  assert(JSON.stringify(original)===before,'keep original errors for diagnostics');
  assert(await validateRegisteredOffer(result,item(),{put:async()=>{throw Error('no second preview needed')}})===result);
 }
});
Deno.test('offer validation preserves real, attributed, mixed and enforced errors',async()=>{
 for(const variant of ['ownAttribute','ownPackage','ownAccolade','otherError','noAttributeName','sentImage','sentOfferField','badName','warningOnly','enforced','unrecognizedEnforcement','wrongAsin','wrongPrice','noStatus','previewInvalid','previewError','previewSku','previewMissing']){
  const i=item();
  const remote:any={...listing(),issues:[{code:'90244',severity:'ERROR',attributeNames:['variation_theme']}]};
  remote.summaries[0].status=['DISCOVERABLE'];
  if(variant==='ownAttribute')remote.attributes.variation_theme=[{name:'INVALID'}];
  if(variant==='noAttributeName')delete remote.issues[0].attributeNames;
  if(variant==='sentImage')remote.issues[0].attributeNames=['main_product_image_locator'];
  if(variant==='sentOfferField')remote.issues[0].attributeNames=['variation_theme','condition_type'];
  if(variant==='badName')remote.issues[0].attributeNames=['variation_theme[0].value'];
  if(variant==='warningOnly')remote.issues.push({code:'1',severity:'ERROR'});
  if(variant==='ownPackage'){remote.issues[0]={code:'100095',severity:'ERROR',attributeNames:['customer_package_type']};remote.attributes.customer_package_type=[{value:'常规包装'}];}
  if(variant==='ownAccolade'){remote.issues[0]={code:'100339',severity:'ERROR',attributeNames:['product_accolade']};remote.attributes.product_accolade=[{value:'own'}];}
  if(variant==='otherError')remote.issues.push({code:'90220',severity:'ERROR',attributeNames:['batteries_included']});
  if(variant==='enforced')remote.issues[0].enforcements={actions:[{action:'LISTING_SUPPRESSED'}]};
  if(variant==='unrecognizedEnforcement')remote.issues[0].enforcements={};
  if(variant==='wrongAsin')remote.summaries[0].asin='B000000000';
  if(variant==='wrongPrice')remote.offers[0].price.amount=100;
  if(variant==='noStatus')delete remote.summaries[0].status;
  let previews=0;
  const result=await validateRegisteredOffer(remote,i,{put:async()=>{
   previews++;
   if(variant==='previewInvalid')return{status:'INVALID'};
   if(variant==='previewError')return{status:'VALID',issues:[{severity:'ERROR',code:'90220'}]};
   if(variant==='previewSku')return{status:'VALID',sku:'other'};
   if(variant==='previewMissing')return null;
   throw Error('must not validate a non-catalog error');
  }});
  assert(result===remote,'keep blocking error for '+variant);
  assert(previews===(variant.startsWith('preview')?1:0),'preview guard '+variant);
 }
});

Deno.test('2474 and 2489: pre-inbound FBA can validate an inherited model error without a live price',async()=>{
 const i={...item(),sales_channel:'FBA2'};
 const remote:any={...listing(),offers:[],fulfillmentAvailability:[],issues:[{code:'100095',severity:'ERROR',attributeNames:['model_name']}]};
 remote.attributes=listingBody(i).attributes;
 remote.summaries[0].status=['DISCOVERABLE'];
 const before=JSON.stringify(remote);let previews=0;
 const result=await validateRegisteredOffer(remote,i,{put:async(sku,body,preview)=>{
  assert(preview===true&&sku===i.sku);
  assert(body.attributes.purchasable_offer[0].our_price[0].schedule[0].value_with_tax===i.planned_price);
  assert(!Object.hasOwn(body.attributes,'model_name'));
  previews++;return{status:'VALID',sku};
 }});
 assert(previews===1&&!!result&&verifiedListing(result,i));
 assert(JSON.stringify(remote)===before);
});
Deno.test('A missing FBA live price never excuses active stock, FBM, uncertain offers, wrong submitted price or enforcement',async()=>{
 for(const variant of ['buyable','stock','fbm','missingOffers','submittedPrice','enforced']){
  const i={...item(),sales_channel:'FBA2'};
  const remote:any={...listing(),offers:[],fulfillmentAvailability:[],issues:[{code:'100095',severity:'ERROR',attributeNames:['model_name']}]};
  remote.attributes=listingBody(i).attributes;remote.summaries[0].status=['DISCOVERABLE'];
  if(variant==='buyable')remote.summaries[0].status.push('BUYABLE');
  if(variant==='stock')remote.fulfillmentAvailability=[{fulfillmentChannelCode:'AMAZON_JP',quantity:1}];
  if(variant==='fbm')i.sales_channel='自己発送2';
  if(variant==='missingOffers')delete remote.offers;
  if(variant==='submittedPrice')remote.attributes.purchasable_offer[0].our_price[0].schedule[0].value_with_tax=1;
  if(variant==='enforced')remote.issues[0].enforcements={actions:[{action:'LISTING_SUPPRESSED'}]};
  let calls=0;
  const result=await validateRegisteredOffer(remote,i,{put:async()=>{calls++;throw Error('must not bypass real error')}});
  assert(result===remote&&calls===0,variant);
 }
});

Deno.test('Native image decoding rejects missing, truncated and oversized JPEG dimensions before allocation',()=>{
 for(const bytes of [
  new Uint8Array([1,2,3]),
  new Uint8Array([255,216,255,192,0,8,8,255,255,255,255,0]),
  new Uint8Array([255,216,255,192,0,20,8,1]),
 ]){
  let rejected=false;try{validateJpegDimensions(bytes)}catch{rejected=true}assert(rejected);
 }
 const data=new Uint8Array(64*64*4).fill(100);
 validateJpegDimensions(jpeg.encode({data,width:64,height:64},80).data);
});

Deno.test('Amazon copies use the same asset at bounded comparison resolution without changing submitted photos',()=>{
 assert(amazonComparisonImageUrl('https://m.media-amazon.com/images/I/71example._SL1500_.jpg')==='https://m.media-amazon.com/images/I/71example._SL256_.jpg');
 assert(amazonComparisonImageUrl('https://m.media-amazon.com/images/I/71example.jpg')==='https://m.media-amazon.com/images/I/71example._SL256_.jpg');
 let blocked=false;try{amazonComparisonImageUrl('https://evil.example/images/I/71example.jpg')}catch{blocked=true}assert(blocked);
});

Deno.test('Only a recorded canonical contribution can be revalidated as an offer without excusing other errors',()=>{
 const i=item(),r:any={sku:i.sku,asin:i.asin,note:'Amazon型番補正:'+JSON.stringify({state:'accepted',sku:i.sku,asin:i.asin,attribute:'model_name',value:'2B-C10BW1',submissionId:'accepted'})};
 const remote:any={...listing(i),issues:[{code:'100095',severity:'ERROR',attributeNames:['model_name']}]};
 remote.attributes.model_name=[{value:'2B-C10BW1',marketplace_id:market}];
 assert(hasRecordedCanonicalModel(remote,r,i));
 for(const variant of ['unaccepted','wrongSku','wrongValue','otherError','enforced','wrongPrice','cleared']){
  const rr=structuredClone(r),copy=structuredClone(remote);
  if(variant==='unaccepted')rr.note=rr.note.replace('"state":"accepted"','"state":"uncertain"');
  if(variant==='wrongSku')rr.sku='other';
  if(variant==='wrongValue')copy.attributes.model_name[0].value='different';
  if(variant==='otherError')copy.issues.push({code:'90220',severity:'ERROR'});
  if(variant==='enforced')copy.issues[0].enforcements={actions:[{action:'LISTING_SUPPRESSED'}]};
  if(variant==='wrongPrice')copy.attributes.purchasable_offer[0].our_price[0].schedule[0].value_with_tax=1;
  if(variant==='cleared')copy.issues=[];
  assert(!hasRecordedCanonicalModel(copy,rr,i),variant);
 }
});

Deno.test('ASIN offer revalidation checks the current schema, preserves selected photos and sales terms, and reserves a single real submission',async()=>{
 for(const variant of ['success','timeout','concurrent','restricted','invalidPreview','wrongSku','wrongPrice','wrongAsin','foreignPhoto','duplicatePhoto','unapproved','wrongSeller','buyable','stock','changedItem','unsupportedField']){
  const i=item(),remote:any=listing(i);
  remote.summaries[0].status=['DISCOVERABLE'];
  if(variant==='buyable')remote.summaries[0].status.push('BUYABLE');
  if(variant==='stock')remote.fulfillmentAvailability=[{quantity:1}];
  const r:any={request_id:requestId,item_id:id,state:'accepted',sku:i.sku,asin:i.asin,price:i.planned_price,item_condition:i.condition,sales_channel:i.sales_channel,description:i.description,seller_id:'seller',photo_ids:[photoId],note:'waiting'};
  if(variant==='wrongAsin')r.asin='B000000000';
  if(variant==='foreignPhoto')r.photo_ids=['foreign'];
  if(variant==='duplicatePhoto')r.photo_ids=[photoId,photoId];
  let reads=0,writes=0,previews=0;
  const svc:any={rpc:async()=>({data:variant!=='unapproved'}),storage:{from:()=>({createSignedUrls:async(paths:string[])=>{assert(paths.join(',')==='photo.jpg');return{data:[{signedUrl:photoUrl}]};}})},from(table:string){let update:any,filters:any={};const q:any={select(){return q},eq(k:string,v:any){filters[k]=v;return q},is(k:string,v:any){filters[k]=v;return q},update(v:any){update=v;return q},single:async()=>{reads++;return{data:{...i,planned_price:variant==='changedItem'&&reads>1?1:i.planned_price}}},maybeSingle:async()=>{if(!update)return{data:r};if(variant==='concurrent'||filters.note!==r.note)return{data:null};Object.assign(r,update);return{data:{request_id:requestId}}},then(resolve:any){if(table==='item_photos')return Promise.resolve({data:[{id:photoId,storage_path:'photo.jpg'}]}).then(resolve);if(update&&filters.note===r.note)Object.assign(r,update);return Promise.resolve({}).then(resolve)}};return q;}};
  const api:any={sellerId:variant==='wrongSeller'?'other':'seller',get:async()=>remote,offerPlan:async()=>({restrictions:variant==='restricted'?[{reason:'approval'}]:[],productType:'PRODUCT',requirements:'LISTING_OFFER_ONLY',rootProperties:variant==='unsupportedField'?[]:Object.keys({...listingBody(i).attributes,...offerImages([photoUrl])})}),put:async(sku:string,payload:any,preview:boolean)=>{
   assert(sku===i.sku&&payload.productType==='PRODUCT'&&payload.requirements==='LISTING_OFFER_ONLY');
   assert(payload.attributes.merchant_suggested_asin[0].value===i.asin&&payload.attributes.purchasable_offer[0].our_price[0].schedule[0].value_with_tax===i.planned_price);
   assert(payload.attributes.fulfillment_availability[0].fulfillment_channel_code==='AMAZON_JP');
   assert(payload.attributes.main_offer_image_locator[0].media_location===photoUrl&&!('model_name'in payload.attributes)&&!('variation_theme'in payload.attributes));
   if(preview){previews++;return{status:variant==='invalidPreview'?'INVALID':'VALID',sku};}
   assert(r.note.startsWith('AmazonASIN再検証:'));writes++;if(variant==='timeout')throw Error('timeout');return{status:'ACCEPTED',submissionId:'asin-only'};
  }};
  const input={action:'revalidate-asin-offer',itemId:id,requestId,expectedSku:variant==='wrongSku'?'changed':i.sku,expectedPrice:variant==='wrongPrice'?1:i.planned_price};
  let result:any;try{result=await revalidateAsinOffer(svc,input,async()=>api);}catch{assert(!['success','concurrent'].includes(variant),variant);}
  assert(writes===(['success','timeout'].includes(variant)?1:0),variant);
  if(['success','timeout'].includes(variant)){assert(r.note.includes(variant==='success'?'accepted':'uncertain'));await revalidateAsinOffer(svc,input,async()=>api);assert(writes===1);}
  if(variant==='success')assert(result.written&&result.photoCount===1);
 }
});
Deno.test('A known model contribution is read-only and needs a fresh valid ASIN-offer preview; unknown or enforced catalog errors stay blocked',async()=>{
 const i=item(),r={sku:i.sku,asin:i.asin,note:'Amazon型番補正:'+JSON.stringify({state:'accepted',sku:i.sku,asin:i.asin,attribute:'model_name',value:'2B-C10BW1',submissionId:'accepted'})};
 for(const variant of ['valid','invalid','enforced','unrecorded','wrongValue']){
  const remote:any=listing(i);remote.summaries[0].status=['DISCOVERABLE'];remote.issues=[{code:'100095',severity:'ERROR',attributeNames:['model_name']}];
  remote.attributes.model_name=[{value:variant==='wrongValue'?'wrong':'2B-C10BW1',marketplace_id:market}];
  if(variant==='enforced')remote.issues[0].enforcements={actions:[{action:'LISTING_SUPPRESSED'}]};
  let previews=0;const before=JSON.stringify(remote);
  const result=await validateRegisteredOffer(remote,i,{put:async(sku,body,preview)=>{assert(preview===true&&body.requirements==='LISTING_OFFER_ONLY'&&!('model_name'in body.attributes));previews++;return{sku,status:variant==='invalid'?'INVALID':'VALID'};}},variant==='unrecorded'?undefined:r);
  assert(JSON.stringify(remote)===before);
  assert((!!result&&verifiedListing(result,i))===(variant==='valid'),variant);
  assert(previews===(['valid','invalid'].includes(variant)?1:0),variant);
 }
});

Deno.test('Inspection compares the receipt-selected photos in their saved order rather than the first six uploaded files',async()=>{
 const i=item(),photos=Array.from({length:8},(_,n)=>({id:'p'+n,storage_path:'photo'+n+'.jpg'})),ids=['p0','p2','p1','p3','p4','p6'];
 const r={item_id:id,request_id:requestId,state:'accepted',sku:i.sku,asin:i.asin,price:i.planned_price,item_condition:i.condition,sales_channel:i.sales_channel,seller_id:'seller',photo_ids:ids};
 const svc:any={from(table:string){const q:any={select(){return q},eq(){return q},order(){return q},maybeSingle:async()=>({data:r}),single:async()=>({data:i}),then(resolve:any){return Promise.resolve({data:photos}).then(resolve)}};return q;},storage:{from:()=>({createSignedUrls:async(paths:string[])=>{assert(paths.join(',')==='photo0.jpg,photo2.jpg,photo1.jpg,photo3.jpg,photo4.jpg,photo6.jpg');return{data:paths.map(path=>({signedUrl:'https://test.supabase.co/'+path}))};}})}};
 const result=await inspectReceipt(svc,{action:'inspect-receipt',itemId:id,requestId,includePhotos:true},async()=>({sellerId:'seller',get:async()=>listing(i)})as any);
 assert(result.photoEvidence?.photoIds.join(',')===ids.join(','));
});

Deno.test('A recorded model correction cannot deadlock FBA registration when a fresh ASIN offer and its selected photos are verified',async()=>{
 const i=item(),remote:any=listing(i);
 remote.summaries[0].status=['DISCOVERABLE'];remote.issues=[{code:'100095',severity:'ERROR',attributeNames:['model_name']}];
 remote.attributes.model_name=[{value:'2B-C10BW1',marketplace_id:market}];
 const r:any={request_id:requestId,item_id:id,state:'accepted',sku:i.sku,asin:i.asin,price:i.planned_price,item_condition:i.condition,sales_channel:i.sales_channel,description:i.description,seller_id:'seller',photo_ids:[photoId],note:'Amazon型番補正:'+JSON.stringify({state:'accepted',sku:i.sku,asin:i.asin,attribute:'model_name',value:'2B-C10BW1',submissionId:'model-only'})};
 let previews=0;
 const svc:any={rpc:async(name:string)=>{assert(name==='listing_photos_approved');return{data:true};},storage:{from:()=>({createSignedUrls:async()=>({data:[{signedUrl:photoUrl}]})})},from(table:string){let update:any;const q:any={select(){return q},eq(){return q},in(){return q},order(){return q},update(value:any){update=value;return q},maybeSingle:async()=>({data:r}),single:async()=>({data:i}),then(resolve:any){if(update)Object.assign(r,update);return Promise.resolve(table==='item_photos'?{data:[{id:photoId,storage_path:'photo.jpg'}]}:{}).then(resolve)}};return q;}};
 const result=await reconcileReceipt(svc,{itemId:id,requestId,expectedSku:i.sku,expectedPrice:i.planned_price},async()=>({sellerId:'seller',get:async()=>remote,put:async(sku:string,payload:any,preview:boolean)=>{assert(preview===true&&payload.requirements==='LISTING_OFFER_ONLY'&&!('model_name'in payload.attributes));previews++;return{status:'VALID',sku};},catalog:async()=>{throw Error('must not repair catalog facts')}})as any);
 assert(result.verified&&r.state==='verified'&&!!r.photos_verified_at&&previews===1);
});

Deno.test('The completion timestamp is written once and returned unchanged on subsequent registration checks',async()=>{
 for(const existing of [null,'2026-11-01T00:00:00.000Z']){
  const i=item(),r:any={request_id:requestId,item_id:id,state:existing?'verified':'accepted',verified_at:existing,sku:i.sku,asin:i.asin,price:i.planned_price,item_condition:i.condition,sales_channel:i.sales_channel,description:i.description,seller_id:'seller',photo_ids:[photoId]};
  const updates:any[]=[];
  const svc:any={rpc:async()=>({data:true}),storage:{from:()=>({createSignedUrls:async()=>({data:[{signedUrl:photoUrl}]})})},from(table:string){let update:any;const q:any={select(){return q},eq(){return q},in(){return q},order(){return q},update(value:any){update=value;updates.push(value);return q},maybeSingle:async()=>({data:r}),single:async()=>({data:i}),then(resolve:any){if(update)Object.assign(r,update);return Promise.resolve(table==='item_photos'?{data:[{id:photoId,storage_path:'photo.jpg'}]}:{}).then(resolve)}};return q;}};
  const connect=async()=>({sellerId:'seller',get:async()=>listing(i)})as any;
  const input={itemId:id,requestId,expectedSku:i.sku,expectedPrice:i.planned_price};
  const first=await reconcileReceipt(svc,input,connect),firstTime=r.verified_at;
  assert(first.verified&&'verifiedAt'in first&&first.verifiedAt===firstTime&&!!firstTime);
  if(existing)assert(!Object.hasOwn(updates[0],'verified_at')&&firstTime===existing);
  const second=await reconcileReceipt(svc,input,connect);
  assert('verifiedAt'in second&&second.verifiedAt===firstTime&&r.verified_at===firstTime&&!Object.hasOwn(updates[updates.length-1],'verified_at'));
 }
});

Deno.test('Inherited catalog-only errors right after submission wait only for a matching, Amazon-validated offer within two hours',async()=>{
 const cases:[string,boolean|'stale'][]=[['ok',true],['previewInvalid',false],['old','stale'],['ownModel',false],['mixed',false],['wrongPrice',false],['wrongAsin',false],['wrongChannel',false],['enforced',false],['accolade',true],['packageType',true],['unreflected',true],['unreflectedOld','stale'],['unreflectedWrongAsin',false],['unreflectedWrongCondition',false],['unreflectedWrongPrice',false],['unreflectedForeignOffer',false],['unreflectedTwoOffers',false],['newCatalogCode',true],['unreflectedBadChannel',false]];
 for(const [variant,waits] of cases){
  const i=item(),remote:any=listing(i);
  // No live offer row yet while FBA shows a quantity, so validateRegisteredOffer cannot verify the offer.
  remote.summaries[0].status=['DISCOVERABLE'];remote.offers=[];remote.fulfillmentAvailability=[{fulfillmentChannelCode:'AMAZON_JP',quantity:1}];
  remote.issues=[{code:'100095',severity:'ERROR',message:"属性'型番'の値は有効な値ではありません。",attributeNames:['model_name']}];
  if(variant==='ownModel')remote.attributes.model_name=[{value:'AQUOS',marketplace_id:market}];
  if(variant==='mixed')remote.issues.push({code:'8541',severity:'ERROR',attributeNames:['purchasable_offer']});
  if(variant==='wrongPrice')remote.attributes.purchasable_offer[0].our_price[0].schedule[0].value_with_tax=(i.planned_price??0)+1;
  if(variant==='wrongAsin')remote.summaries[0].asin='B000000000';
  if(variant==='wrongChannel')remote.attributes.fulfillment_availability=[{fulfillment_channel_code:'DEFAULT',quantity:1}];
  if(variant==='enforced')remote.issues[0].enforcements={actions:[{action:'LISTING_SUPPRESSED'}]};
  if(variant==='accolade')remote.issues=[{code:'100339',severity:'ERROR',attributeNames:['product_accolade']}];
  if(variant==='packageType')remote.issues=[{code:'100095',severity:'ERROR',attributeNames:['customer_package_type']}];
  // 2546：送信直後は、カタログ側のエラーだけが先に返り、出品内容（価格・コンディション・配送方式）がまだ出ていない。
  if(variant.startsWith('unreflected')){remote.issues=[{code:'90244',severity:'ERROR',attributeNames:['variation_theme']}];delete remote.summaries[0].conditionType;delete remote.attributes.purchasable_offer;delete remote.attributes.fulfillment_availability;remote.fulfillmentAvailability=[];}
  if(variant==='unreflectedWrongAsin')remote.summaries[0].asin='B000000000';
  if(variant==='unreflectedWrongCondition')remote.summaries[0].conditionType='used_acceptable';
  if(variant==='unreflectedForeignOffer')remote.attributes.purchasable_offer=[{audience:'ALL',currency:'USD',marketplace_id:market,our_price:[{schedule:[{value_with_tax:i.planned_price}]}]}];
  if(variant==='unreflectedTwoOffers')remote.attributes.purchasable_offer=[{audience:'ALL',currency:'JPY',marketplace_id:market,our_price:[{schedule:[{value_with_tax:i.planned_price}]}]},{audience:'B2B',currency:'JPY',marketplace_id:market,our_price:[{schedule:[{value_with_tax:1}]}]}];
  if(variant==='unreflectedBadChannel')remote.attributes.fulfillment_availability={fulfillment_channel_code:'AMAZON_JP'};
  if(variant==='newCatalogCode')remote.issues=[{code:'99999',severity:'ERROR',attributeNames:['item_name']}];
  if(variant==='unreflectedWrongPrice')remote.attributes.purchasable_offer=[{audience:'ALL',currency:'JPY',marketplace_id:market,our_price:[{schedule:[{value_with_tax:(i.planned_price??0)+1}]}]}];
  const created=new Date(Date.now()-(variant==='old'||variant==='unreflectedOld'?3*3600000:5*60000)).toISOString();
  const r:any={request_id:requestId,item_id:id,state:'accepted',created_at:created,sku:i.sku,asin:i.asin,price:i.planned_price,item_condition:i.condition,sales_channel:i.sales_channel,description:i.description,seller_id:'seller',photo_ids:[photoId]};
  const svc:any={rpc:async()=>({data:true}),storage:{from:()=>({createSignedUrls:async()=>({data:[{signedUrl:photoUrl}]})})},from(table:string){let update:any;const q:any={select(){return q},eq(){return q},in(){return q},order(){return q},update(value:any){update=value;return q},maybeSingle:async()=>({data:r}),single:async()=>({data:i}),then(resolve:any){if(update)Object.assign(r,update);return Promise.resolve(table==='item_photos'?{data:[{id:photoId,storage_path:'photo.jpg'}]}:{}).then(resolve)}};return q;}};
  const put=async(sku:string,payload:any,preview:boolean)=>{assert(preview===true&&payload.requirements==='LISTING_OFFER_ONLY'&&!('model_name'in payload.attributes),'only offer previews are allowed');return variant==='previewInvalid'?{status:'INVALID',issues:[{code:'X',severity:'ERROR'}]}:{status:'VALID',sku};};
  let result:any,error:any;
  try{result=await reconcileReceipt(svc,{itemId:id,requestId,expectedSku:i.sku,expectedPrice:i.planned_price},async()=>({sellerId:'seller',get:async()=>remote,put,catalog:async()=>{throw Error('must not touch catalog')}})as any);}catch(e){error=e;}
  // 2026-12-03：2時間を過ぎてもエラーにせず、確認を促す表示で待つ（完了にはしない）。
  if(waits==='stale')assert(!error&&result.verified===false&&result.state==='accepted'&&/2時間を過ぎても/.test(result.note)&&r.state==='accepted','must flag, not fail: '+variant+' '+(error?.message??''));
  else if(waits)assert(!error&&result.verified===false&&result.state==='accepted'&&/再確認/.test(result.note)&&r.state==='accepted','must wait: '+variant);
  else assert(error&&/商品登録にエラー/.test(error.message),'must still fail: '+variant);
 }
});
Deno.test('A receipt whose price was later followed on Amazon matches the current planned price without losing the original price',()=>{
 const i=item(),base:any={asin:i.asin,sales_channel:i.sales_channel,price:(i.planned_price??0)+500,item_condition:i.condition,description:i.description};
 assert(!sameReceiptContent(i,base),'stale original price must not match');
 assert(sameReceiptContent(i,{...base,followed_price:i.planned_price}),'followed price must match');
 assert(!sameReceiptContent(i,{...base,followed_price:(i.planned_price??0)+1}),'a different followed price must not match');
});

Deno.test('preview-listing only runs a validation preview with the listing photos and never writes',async()=>{
 for(const variant of ['ok','invalid','registered','conflict','notReady','unapproved','unapprovedInvalid']){
  const i={...item(),status:variant==='notReady'?'出品中':'商品登録前'};
  let writes=0,previews=0;
  const svc:any={rpc:async()=>({data:!variant.startsWith('unapproved')}),storage:{from:()=>({createSignedUrls:async(paths:string[])=>{assert(!variant.startsWith('unapproved'),'unapproved photos are never signed for Amazon');assert(paths.join(',')==='photo.jpg');return{data:[{signedUrl:photoUrl}]};}})},from(table:string){const q:any={select(){return q},eq(){return q},is(){return q},order(){return q},single:async()=>({data:i}),update(){writes++;return q},insert(){writes++;return q},upsert(){writes++;return q},delete(){writes++;return q},then(resolve:any){return Promise.resolve(table==='item_photos'?{data:[{id:photoId,storage_path:'photo.jpg'}]}:{}).then(resolve);}};return q;}};
  const remote=variant==='registered'?listing(i):variant==='conflict'?listing({...i,asin:'B000000000'}):null;
  const api:any={sellerId:'seller',get:async()=>remote,catalog:async()=>({asin:i.asin,attributes:{}}),put:async(_sku:string,payload:any,preview:boolean)=>{assert(preview===true);if(variant.startsWith('unapproved'))assert(!Object.keys(payload.attributes).some(k=>k.includes('image')),'no unapproved photos');else assert(payload.attributes.main_offer_image_locator[0].media_location===photoUrl);previews++;return variant==='invalid'||variant==='unapprovedInvalid'?{status:'INVALID',issues:[{severity:'ERROR',code:'90000',message:'bad'}]}:{status:'VALID',issues:[]};}};
  const result:any=await previewListing(svc,{action:'preview-listing',itemId:id},async()=>api);
  assert(writes===0,variant);
  assert(result.result===({ok:'ok',invalid:'error',registered:'registered',conflict:'conflict',notReady:'skip',unapproved:'photo-unapproved',unapprovedInvalid:'error'} as any)[variant],variant+':'+result.result);
  assert(previews===(['ok','invalid','unapproved','unapprovedInvalid'].includes(variant)?1:0),variant);
  if(variant==='invalid')assert(result.errors[0].startsWith('90000'));
 }
});

Deno.test('Amazon 400 errors show their code and message, without secrets',()=>{
 const shown=apiErrors({errors:[{code:'InvalidInput',message:'Request has missing or invalid parameters and cannot be parsed.',details:''},{code:'X',message:'bad Bearer abc'}]});
 assert(shown[0]==='InvalidInput：Request has missing or invalid parameters and cannot be parsed.',shown[0]);
 assert(shown[1]==='X',shown[1]);
 assert(apiErrors(null).length===0&&apiErrors({issues:[]}).length===0);
});

Deno.test('2560: lithium battery declarations already in the Amazon catalog are forwarded unchanged, never invented',()=>{
 const catalog={attributes:{
  number_of_lithium_ion_cells:[{value:1,marketplace_id:'A1VC38T7YXB528'}],
  num_batteries:[{quantity:1,type:'lithium_ion',marketplace_id:'A1VC38T7YXB528'}],
  lithium_battery:[{energy_content:[{unit:'watt_hours',value:6.5}],weight:[{unit:'grams',value:100}],packaging:[{value:'batteries_only'}],marketplace_id:'A1VC38T7YXB528'},{energy_content:[{unit:'watt_hours',value:99}],marketplace_id:'OTHER'}],
 }};
 const body=listingBody(item(),catalog);
 assert(JSON.stringify(body.attributes.lithium_battery)===JSON.stringify([catalog.attributes.lithium_battery[0]]),'only the Japan entry, unchanged');
 assert(body.attributes.num_batteries[0].quantity===1&&body.attributes.num_batteries[0].type==='lithium_ion');
 assert(body.attributes.number_of_lithium_ion_cells[0].value===1);
 catalog.attributes.lithium_battery[0].energy_content[0].value=1;
 assert(body.attributes.lithium_battery[0].energy_content[0].value===6.5,'a copy, not a shared reference');
 const plain=listingBody(item(),{attributes:{}});
 for(const name of ['num_batteries','number_of_lithium_ion_cells','number_of_lithium_metal_cells','lithium_battery'])assert(!(name in plain.attributes),'not invented: '+name);
});

Deno.test('Errors on forwarded battery declarations are never treated as catalog-side',()=>{
 for(const name of ['num_batteries','number_of_lithium_ion_cells','number_of_lithium_metal_cells','lithium_battery','battery','batteries_required','supplier_declared_dg_hz_regulation','batteries_included'])
  assert(!inheritedCatalogIssue({code:'90220',severity:'ERROR',attributeNames:[name]},{attributes:{}}),'must stop: '+name);
 // 送っていないカタログ項目は従来どおりカタログ側。
 assert(inheritedCatalogIssue({code:'90244',severity:'ERROR',attributeNames:['variation_theme']},{attributes:{}}));
});

Deno.test('Same photograph with Amazon resampling detail (up to ~4% sharp-difference blocks) still matches; different photographs do not',()=>{
 const base=Array.from({length:768},(_,i)=>(i*37)%200+20);
 // 2475の5枚目相当：平均の差 約3.8、差の大きい点 約3.5%
 const resampled=base.map((v,i)=>i%28===0?v+40:v+2);
 const mean=(a:number[],b:number[])=>a.reduce((s,v,i)=>s+Math.abs(v-b[i]),0)/a.length;
 assert(mean(base,resampled)<8);
 assert(samePhotograph({ratio:1,pixels:base},{ratio:1,pixels:resampled}),'resampled copy must match');
 // 違う写真（平均の差 23以上）は一致しない
 const other=base.map((v,i)=>(v+23+(i%7))%255);
 assert(!samePhotograph({ratio:1,pixels:base},{ratio:1,pixels:other}),'different photo must not match');
 // 差の大きい点が10%を超えるものは一致しない
 const noisy=base.map((v,i)=>i%8===0?v+50:v);
 assert(!samePhotograph({ratio:1,pixels:base},{ratio:1,pixels:noisy}),'too many sharp differences must not match');
});

Deno.test('2560: battery weight from the Amazon catalog is forwarded with the cell composition, never invented',()=>{
 const withWeight=listingBody(item(),{attributes:{battery:[{cell_composition:[{value:'lithium_ion'}],weight:[{unit:'grams',value:120}],marketplace_id:'A1VC38T7YXB528'}]}});
 assert(JSON.stringify(withWeight.attributes.battery)===JSON.stringify([{cell_composition:[{value:'lithium_ion'}],weight:[{unit:'grams',value:120}],marketplace_id:'A1VC38T7YXB528'}]));
 const noWeight=listingBody(item(),{attributes:{battery:[{cell_composition:[{value:'alkaline'}]}]}});
 assert(!('weight' in noWeight.attributes.battery[0]),'no invented weight');
 const badWeight=listingBody(item(),{attributes:{battery:[{cell_composition:[{value:'alkaline'}],weight:[{unit:'grams',value:'heavy'}]}]}});
 assert(!('weight' in badWeight.attributes.battery[0]),'invalid weight is not sent');
});

Deno.test('Amazon calls wait and retry on 429 and temporary failures; writes retry only 429',async()=>{
 const saved=globalThis.fetch,waits:number[]=[],wait=async(ms:number)=>{waits.push(Math.floor(ms/1000)*1000);};
 try{
  let n=0;globalThis.fetch=(async()=>{n++;return n<3?new Response('{}',{status:429,headers:n===1?{'retry-after':'3'}:{}}):new Response('{"ok":true}',{status:200});}) as typeof fetch;
  let r=await amazonFetch('https://x.example/a',{},false,wait);if(r.status!==200||n!==3||waits.join()!=='3000,2000')throw new Error('read 429 retry '+n+' '+waits);
  n=0;waits.length=0;globalThis.fetch=(async()=>{n++;return new Response('{}',{status:503});}) as typeof fetch;
  r=await amazonFetch('https://x.example/a',{},false,wait);if(r.status!==503||n!==4||waits.join()!=='1000,2000,4000')throw new Error('read 503 gives up after 3 retries');
  n=0;waits.length=0;r=await amazonFetch('https://x.example/a',{method:'PUT'},true,wait);if(r.status!==503||n!==1)throw new Error('write must not retry 5xx');
  n=0;globalThis.fetch=(async()=>{n++;return n<2?new Response('{}',{status:429}):new Response('{}',{status:200});}) as typeof fetch;
  r=await amazonFetch('https://x.example/a',{method:'PUT'},true,wait);if(r.status!==200||n!==2)throw new Error('write retries 429');
  n=0;globalThis.fetch=(async()=>{n++;throw new TypeError('network');}) as typeof fetch;
  let threw=false;try{await amazonFetch('https://x.example/a',{method:'PUT'},true,wait);}catch{threw=true;}if(!threw||n!==1)throw new Error('write must not retry network errors');
  n=0;threw=false;try{await amazonFetch('https://x.example/a',{},false,wait);}catch{threw=true;}if(!threw||n!==4)throw new Error('read retries network errors');
  n=0;waits.length=0;const at=new Date(Date.now()+6500).toUTCString();globalThis.fetch=(async()=>{n++;return n<2?new Response('{}',{status:429,headers:{'retry-after':at}}):new Response('{}',{status:200});}) as typeof fetch;
  r=await amazonFetch('https://x.example/a',{},false,wait);if(r.status!==200||!(waits[0]>=5000&&waits[0]<=7000))throw new Error('Retry-After date is honoured '+waits);
  n=0;globalThis.fetch=(async()=>{n++;return new Response('{}',{status:400});}) as typeof fetch;
  r=await amazonFetch('https://x.example/a',{},false,wait);if(r.status!==400||n!==1)throw new Error('400 is not retried');
 }finally{globalThis.fetch=saved;}
});
Deno.test('photo check keeps our photo signatures and does not download the same photo again',async()=>{
 await prepareImageDecoder();
 const raster=(size:number,reverse=false)=>{const data=new Uint8Array(size*size*4);for(let y=0;y<size;y++)for(let x=0;x<size;x++){const k=(y*size+x)*4;data[k]=reverse?20:210;data[k+1]=x<size/2?40:150;data[k+2]=y<size/2?220:20;data[k+3]=255;}return{data,width:size,height:size};};
 const requested:string[]=[];
 const bytes=new Map([['https://approved.example/keep-a.jpg',jpeg.encode(raster(192),95).data],['https://approved.example/keep-b.jpg',jpeg.encode(raster(192,true),95).data],['https://m.media-amazon.com/keep-a.jpg',jpeg.encode(raster(96),50).data],['https://m.media-amazon.com/keep-b.jpg',jpeg.encode(raster(96,true),50).data]]);
 const fetcher=(async(input:RequestInfo|URL)=>{requested.push(String(input));const data=bytes.get(String(input));if(!data)return new Response('',{status:404});return new Response(data as any,{headers:{'content-length':String(data.length)}});})as typeof fetch;
 const saved=new Map<string,any>();let puts=0;
 const store={get:async(key:string)=>saved.get(key)??null,put:async(key:string,value:any)=>{puts++;saved.set(key,JSON.parse(JSON.stringify(value)));}};
 const images=offerImages(['https://approved.example/keep-a.jpg','https://approved.example/keep-b.jpg']);
 const remote={attributes:{main_product_image_locator:[{marketplace_id:market,media_location:'https://m.media-amazon.com/keep-a.jpg'}],other_product_image_locator_1:[{marketplace_id:market,media_location:'https://m.media-amazon.com/keep-b.jpg'}]}};
 const first=await verifyAmazonPhotoCopies(remote,images,false,fetcher,store,['sku/a.jpg','sku/b.jpg']);
 assert(first.verified&&puts===2&&saved.has('sku/a.jpg')&&saved.has('sku/b.jpg'),'first check computes and keeps both signatures');
 // 2回目：こちらの写真は読めない状態にしても、残した特徴で同じ結果になる（写真を読みに行かない）。
 bytes.delete('https://approved.example/keep-a.jpg');bytes.delete('https://approved.example/keep-b.jpg');requested.length=0;
 const second=await verifyAmazonPhotoCopies(remote,images,false,fetcher,store,['sku/a.jpg','sku/b.jpg']);
 assert(second.verified&&!requested.some(u=>u.startsWith('https://approved.example/')),'second check uses kept signatures without downloading our photos');
 // 残した特徴が壊れていれば写真から計算し直す。保存先の失敗は照合を止めない。
 saved.set('sku/a.jpg',{ratio:1,pixels:[1,2,3]});bytes.set('https://approved.example/keep-a.jpg',jpeg.encode(raster(192),95).data);requested.length=0;
 const broken={get:async(key:string)=>{if(key==='sku/b.jpg')throw new Error('db down');return saved.get(key)??null;},put:async()=>{throw new Error('db down');}};
 bytes.set('https://approved.example/keep-b.jpg',jpeg.encode(raster(192,true),95).data);
 const third=await verifyAmazonPhotoCopies(remote,images,false,fetcher,broken,['sku/a.jpg','sku/b.jpg']);
 assert(third.verified,'invalid or unreadable kept signatures fall back to the photo');
 // 別の写真（関数のメモリにまだ無いURL）で、壊れた特徴のときに写真を読みに行くことを確かめる。
 bytes.set('https://approved.example/fresh-a.jpg',jpeg.encode(raster(192),95).data);requested.length=0;
 const freshImages=offerImages(['https://approved.example/fresh-a.jpg']),freshRemote={attributes:{main_product_image_locator:[{marketplace_id:market,media_location:'https://m.media-amazon.com/keep-a.jpg'}]}};
 const fifth=await verifyAmazonPhotoCopies(freshRemote,freshImages,false,fetcher,{get:async()=>({ratio:1,pixels:[1]}),put:async()=>{throw new Error('db down');}},['sku/fresh-a.jpg']);
 assert(fifth.verified&&requested.includes('https://approved.example/fresh-a.jpg'),'broken kept signature reads the photo');
 // 違う写真の特徴が残っていても、違う写真は一致しない（基準は変わらない）。
 const wrong=new Map([['sku/a.jpg',saved.get('sku/b.jpg')]]);
 const fourth=await verifyAmazonPhotoCopies(remote,images,false,fetcher,{get:async(k:string)=>wrong.get(k)??null,put:async()=>{}},['sku/a.jpg',null]);
 assert(!fourth.verified,'a different kept signature does not match');
});
Deno.test('kept photo signatures are keyed by the file version, so an overwritten photo is computed again',async()=>{
 let version='v1';const calls:any[]=[];
 const svc:any={rpc:async(name:string,args:any)=>{calls.push([name,args]);assert(name==='item_photo_object_versions');return{data:args.p_paths.filter((p:string)=>p!=='sku/gone.jpg').map((p:string)=>({storage_path:p,object_version:version+':etag:20261209'}))};}};
 const a=await photoSignatureKeys(svc,['sku/a.jpg','sku/gone.jpg',null,'sku/a.jpg']);
 assert(a[0]==='sku/a.jpg#v1:etag:20261209'&&a[1]===null&&a[2]===null&&a[3]===a[0],'version key, missing photo and empty slot');
 assert(calls.length===1&&calls[0][1].p_paths.join(',')==='sku/a.jpg,sku/gone.jpg','asks once for distinct paths');
 version='v2';const b=await photoSignatureKeys(svc,['sku/a.jpg']);assert(b[0]!==a[0],'overwritten file gets a new key');
 const failing:any={rpc:async()=>({error:{message:'down'}})};assert((await photoSignatureKeys(failing,['sku/a.jpg']))[0]===null,'unknown version keeps nothing');
 const throwing:any={rpc:async()=>{throw new Error('down');}};assert((await photoSignatureKeys(throwing,['sku/a.jpg']))[0]===null,'errors keep nothing');
 const blank:any={rpc:async()=>({data:[{storage_path:'sku/a.jpg',object_version:'::'}]})};assert((await photoSignatureKeys(blank,['sku/a.jpg']))[0]===null,'empty version keeps nothing');
 assert((await photoSignatureKeys(svc,Array.from({length:13},(_,i)=>'sku/'+i+'.jpg'))).every(k=>k===null),'too many paths keeps nothing');
 const rows=new Map<string,any>();const db:any={from(table:string){assert(table==='item_photo_signatures');let key='';const q:any={select(){return q},eq(col:string,value:string){assert(col==='photo_key');key=value;return q},maybeSingle:async()=>({data:rows.get(key)??null}),upsert:async(row:any,opt:any)=>{assert(opt.onConflict==='photo_key'&&opt.ignoreDuplicates===true);if(!rows.has(row.photo_key))rows.set(row.photo_key,row);return{}}};return q;}};
 const store=signatureStore(db),sig={ratio:1.5,pixels:Array.from({length:768},(_,i)=>i/3)};
 await store.put('k1',sig);const got=await store.get('k1');assert(got&&got.ratio===1.5&&got.pixels.length===768&&got.pixels[767]===767/3,'store keeps and returns the signature');
 assert(await store.get('k2')===null,'unknown key is empty');
});
Deno.test('photo check that cannot fetch images is reported as unavailable, not as a different photograph',async()=>{
 const listing={attributes:{main_product_image_locator:[{marketplace_id:'A1VC38T7YXB528',media_location:'https://m.media-amazon.com/images/I/abc.jpg'}]}};
 const images={main_offer_image_locator:[{media_location:'https://example.supabase.co/storage/v1/object/sign/a.jpg'}]};
 const down=(async()=>new Response('',{status:503})) as typeof fetch;
 const result=await verifyAmazonPhotoCopies(listing,images,false,down);
 if(result.verified||!result.unavailable)throw new Error('fetch failure must be unavailable');
 const untrusted={attributes:{main_product_image_locator:[{marketplace_id:'A1VC38T7YXB528',media_location:'https://untrusted.example/x.jpg'}]}};
 const okSource=(async()=>new Response(new Uint8Array([1,2,3]),{status:200})) as typeof fetch;
 const r2=await verifyAmazonPhotoCopies(untrusted,images,false,okSource);
 if(r2.verified||r2.unavailable)throw new Error('untrusted or unsupported image is a mismatch, not unavailable');
 const amazonListing={attributes:{main_product_image_locator:[{marketplace_id:'A1VC38T7YXB528',media_location:'https://m.media-amazon.com/images/I/abc.jpg'}]}};
 const broken=(async()=>new Response(new Uint8Array([255,216,0,1,2,3]),{status:200})) as typeof fetch;
 const r3=await verifyAmazonPhotoCopies(amazonListing,images,false,broken);
 if(r3.verified||r3.unavailable)throw new Error('invalid JPEG is a mismatch, not unavailable');
 const huge=(async()=>new Response(new Uint8Array([1]),{status:200,headers:{'content-length':String(9*1024*1024)}})) as typeof fetch;
 const r4=await verifyAmazonPhotoCopies(amazonListing,images,false,huge);
 if(r4.verified||r4.unavailable)throw new Error('oversized image is a mismatch, not unavailable');
 const offline=(async()=>{throw new TypeError('network');}) as typeof fetch;
 const r5=await verifyAmazonPhotoCopies(amazonListing,images,false,offline);
 if(r5.verified||!r5.unavailable)throw new Error('network failure is unavailable');
});

Deno.test('scheduled reconcile only touches receipts still being confirmed and never throws',async()=>{
 const id='11111111-1111-4111-8111-111111111111';
 const svc=(row:any)=>({from:(t:string)=>{const q:any={select:()=>q,eq:()=>q,maybeSingle:async()=>({data:t==='amazon_listing_submissions'?row:null,error:null}),single:async()=>({data:null,error:{message:'x'}})};return q;}});
 for(const state of ['verified','failed'])if((await reconcilePending(svc({request_id:id,item_id:id,state}),id,(async()=>{throw new Error('must not connect');}) as any)).result!=='skip')throw new Error('non-pending receipt must be skipped');
 if((await reconcilePending(svc({request_id:id,item_id:id,state:'accepted'}),id,(async()=>{throw new Error('must not connect');}) as any)).result!=='skip')throw new Error('missing item is skipped');
});

Deno.test('Amazon rejection reason is saved on the pending receipt without changing its state',async()=>{
 const calls:any[]=[];
 const svc={from:(t:string)=>{const q:any={update:(v:any)=>{calls.push(['update',t,v]);return q;},eq:(...a:any[])=>{calls.push(['eq',...a]);return q;},in:(...a:any[])=>{calls.push(['in',...a]);return q;},or:(f:string)=>{calls.push(['or',f]);return Promise.resolve({error:null});}};return q;}};
 const {SafeError}=await import('./index.ts') as any;
 const reject=new SafeError(422,'Amazonの商品登録にエラーがあります。18503：この商品には他にも出品制限事項があります。');
 if(!(await recordRejection(svc,'req-1',reject)))throw new Error('rejection must be recorded');
 const update=calls.find(c=>c[0]==='update');
 if(update[1]!=='amazon_listing_submissions'||update[2].note!=='18503：この商品には他にも出品制限事項があります。'||'state' in update[2])throw new Error('only the note is written: '+JSON.stringify(update));
 if(!calls.some(c=>c[0]==='in'&&c[1]==='state'&&c[2].join()==='accepted,uncertain,submitting'))throw new Error('verified receipts must not be touched');
 const filter=calls.find(c=>c[0]==='or')?.[1]??'';
 if(!filter.includes('note.is.null')||!filter.includes('note.eq.Amazon受付済み・登録結果を確認中')||!filter.includes('note.match.'))throw new Error('only blank, waiting or earlier rejection notes may be replaced: '+filter);
 const pattern=new RegExp(filter.match(/note\.match\."([^"]+)"/)![1]);
 for(const kept of ['Amazon価格補正:{"a":1}','AmazonASIN確認:x','Amazonモデル確認:y'])if(pattern.test(kept))throw new Error('audit note would be replaced: '+kept);
 if(!pattern.test('18503：この商品には他にも出品制限事項があります。'))throw new Error('earlier rejection note must be replaceable');
 if(!pattern.test('8541'))throw new Error('code-only rejection note must be replaceable');
 calls.length=0;
 for(const e of [new SafeError(409,'確認対象の出品内容が変更されています。'),new SafeError(502,'Amazonの商品登録にエラーがあります。x'),new Error('boom')])
  if(await recordRejection(svc,'req-1',e))throw new Error('other errors must not be recorded');
 if(calls.length)throw new Error('nothing written for other errors');
});

Deno.test('2625: a failed preview shows only the battery facts of the catalog',()=>{
 const facts=catalogBatteryFacts({attributes:{batteries_required:[{value:true}],num_batteries:[{quantity:1}],number_of_lithium_ion_cells:[{value:1}],item_name:[{value:'x'}]}});
 assert(Object.keys(facts).sort().join()==='batteries_required,num_batteries,number_of_lithium_ion_cells');
 assert(Object.keys(catalogBatteryFacts(null)).length===0);
});

Deno.test('battery-facts only reads the catalog and never accepts malformed ASINs',async()=>{
 const api:any={catalog:async(asin:string)=>{if(asin==='B000000002')throw Error('x');return{asin,attributes:{num_batteries:[{quantity:1}],item_name:[{value:'x'}]}};},put:async()=>{throw Error('must not write')}};
 const result:any=await batteryFacts({action:'battery-facts',asins:['B000000001','B000000002']},async()=>api);
 assert(JSON.stringify(result.items)===JSON.stringify([{asin:'B000000001',battery:{num_batteries:[{quantity:1}]}},{asin:'B000000002',error:'取得できません。'}]));
 for(const asins of [[],['bad'],'B000000001',Array(6).fill('B000000001')]){let status=0;try{await batteryFacts({action:'battery-facts',asins},async()=>api);}catch(e:any){status=e.status;}assert(status===400);}
});

Deno.test('2625: entered battery count and total weight fill only what the catalog lacks',async()=>{
 const mp='A1VC38T7YXB528',catalog:any={asin:'B0CK2HQSV8',attributes:{number_of_lithium_ion_cells:[{value:1,marketplace_id:mp}],battery:[{cell_composition:[{value:'lithium_ion'}],weight:[{unit:'grams',value:0}],marketplace_id:mp}],batteries_included:[{value:true,marketplace_id:mp}],batteries_required:[{value:true,marketplace_id:mp}]}};
 const before=JSON.stringify(catalog),a=listingBody(item(),withBattery(catalog,{count:3,weightGrams:12.5})).attributes;
 assert(JSON.stringify(a.num_batteries)===JSON.stringify([{quantity:3,type:'lithium_ion',marketplace_id:mp}]),JSON.stringify(a.num_batteries));
 assert(JSON.stringify(a.battery)===JSON.stringify([{cell_composition:[{value:'lithium_ion'}],weight:[{unit:'grams',value:12.5}],marketplace_id:mp}]),JSON.stringify(a.battery));
 assert(a.batteries_included[0].value===true&&JSON.stringify(catalog)===before,'consistent declaration, catalog untouched');
 const good:any={attributes:{num_batteries:[{quantity:1,type:'lithium_ion'}],battery:[{cell_composition:[{value:'lithium_ion'}],weight:[{unit:'grams',value:100}]}]}},kept=listingBody(item(),withBattery(good,{count:9,weightGrams:9})).attributes;
 assert(kept.num_batteries[0].quantity===1&&kept.battery[0].weight[0].value===100,'correct catalog values win');
 const none=listingBody(item(),withBattery({attributes:{}},{count:2,weightGrams:46})).attributes;
 assert(JSON.stringify(none.battery)===JSON.stringify([{weight:[{unit:'grams',value:46}],marketplace_id:mp}])&&none.num_batteries[0].quantity===2&&none.num_batteries[0].type==='unknown'&&none.batteries_included[0].value===false,'weight is sent even when the catalog has no battery data');
 assert(listingBody(item(),withBattery(catalog,null)).attributes.batteries_included[0].value===false,'unchanged without a declaration');
 for(const bad of [{count:0,weightGrams:1},{count:1.5,weightGrams:1},{count:1,weightGrams:0},{count:1,weightGrams:'5'},{count:1,weightGrams:NaN}]){let status=0;try{batteryDeclaration(bad);}catch(e:any){status=e.status;}assert(status===400,JSON.stringify(bad));}
 assert(batteryMissing({issues:[{severity:'ERROR',code:'90220',message:"'電池の重量（グラム）' は必須ですが、入力されていません。"}]}));
 for(const name of ['num_batteries','battery'])assert(batteryMissing({issues:[{severity:'ERROR',code:'90220',message:'required',attributeNames:[name]}]}),name);
 assert(!batteryMissing({issues:[{severity:'ERROR',code:'90220',message:"'色' は必須です"}]})&&!batteryMissing(null));
 const svc=(data:any)=>({from:()=>{const q:any={select:()=>q,eq:()=>q,maybeSingle:async()=>({data})};return q;}});
 assert(JSON.stringify(await savedBattery(svc({battery_count:3,battery_weight_g:'12.50'}),'B0CK2HQSV8'))===JSON.stringify({count:3,weightGrams:12.5}));
 assert(await savedBattery(svc(null),'B0CK2HQSV8')===null);
});
Deno.test('電池の値が無い商品はその場で決めて覚え、前の値は上書きしない',async()=>{
 const make=(saved:any)=>{const writes:any[]=[];return{writes,from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:saved})})}),upsert:async(row:any,options:any)=>{writes.push([row,options]);saved??=row;return{error:null};}})};};
 const load=async()=>({asin:'B000000001'}),estimate=async()=>({count:2,weightGrams:9});
 const empty=make(null);assert(JSON.stringify(await suggestBattery(empty,'B000000001',load,estimate))===JSON.stringify({count:2,weightGrams:9}));
 assert(empty.writes.length===1&&empty.writes[0][1].ignoreDuplicates===true&&!('declared_by' in empty.writes[0][0]));
 const kept=make({battery_count:3,battery_weight_g:15});let read=0;
 assert((await suggestBattery(kept,'B000000001',async()=>{read++;return{};},estimate))?.weightGrams===15&&read===0&&kept.writes.length===0,'saved value wins without reading Amazon');
 const none=make(null);assert(await suggestBattery(none,'B000000001',load,async()=>null)===null&&none.writes.length===0);
 let status=0;try{await suggestBattery(make(null),'B000000002',load,estimate);}catch(e:any){status=e.status;}assert(status===409);
});
Deno.test('asin-search only reads the Japanese catalog',async()=>{
 const api:any={searchCatalog:async()=>({items:[{asin:'B000000001',summaries:[{marketplaceId:'A1VC38T7YXB528',itemName:'x',modelNumber:'m'}]}]})};
 assert((await asinSearch({action:'asin-search',keywords:'x'},async()=>api)).items[0].asin==='B000000001');
 for(const keywords of ['',null,'a'.repeat(101)]){let status=0;try{await asinSearch({action:'asin-search',keywords},async()=>api);}catch(e:any){status=e.status;}assert(status===400);}
});
