import {handler} from './index.ts';
import {senders,type Plan} from './workflow.ts';

const assert=(value:unknown,message='assertion failed')=>{if(!value)throw new Error(message);};
const equal=(a:unknown,b:unknown)=>assert(JSON.stringify(a)===JSON.stringify(b),`Expected ${JSON.stringify(b)}; got ${JSON.stringify(a)}`);
const id='11710aa0-1111-4111-8111-111111111111',itemId='22720aa0-2222-4222-8222-222222222222';
const sku='2470-AAAA-20261107-400',asin='B015INS3IE',shipment='sh-test',market='A1VC38T7YXB528';
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});

Deno.test('FBA2 draft resumes through confirmed small parcel shipment, labels and received BUYABLE stock',async()=>{
 const original=globalThis.fetch;
 const env:Record<string,string>={SUPABASE_URL:'https://database.invalid',SUPABASE_ANON_KEY:'anon',SUPABASE_SERVICE_ROLE_KEY:'service',
  AMAZON_2_LWA_CLIENT_ID:'fba2',AMAZON_2_LWA_CLIENT_SECRET:'secret',AMAZON_2_LWA_REFRESH_TOKEN:'fba2refresh',AMAZON_2_SELLER_ID:'A3E7BXJWH9TP11'};
 for(const [key,value] of Object.entries(env))Deno.env.set(key,value);
 let plan:Plan={id,account:'FBA2',name:'担当者2026/11/7',staff_id:'own',stage:'draft',revision:0,created_at:'',amazon_id:null,pending:null,work:{},
  fba_inbound_items:[{item_id:itemId,sku,asin,title:'商品',condition:'非常に良い',sales_channel:'FBA2'}]};
 let received=0,available=0,buyable=false,published=0,remoteCalls=0,failAfterCreate=false,ambiguousPacking=false,staff='own';
 let receiptPages:'single'|'paged'|'repeated'='single';
 let prepCategory='NONE',inventoryChanged=false,prepRejected=false,labelRequired=false,packingReadRejected=false;
 let liveSku=sku,aliasOwner=itemId;
 let packingFees:unknown=[],extraPackingChoice=false,packingAccepted=false;
 const box={length:40,width:30,height:20,weight:4,items:[itemId]};
 const editedBox={...box,length:42.5,weight:5.25};
 let boxResponse:'reject'|'lost'|'accept'='reject',remoteBox=box;
 const resizedBox={...editedBox,width:35,height:25};
 const requests:{path:string;method:string;body:any}[]=[];
 let expectedLabelIds='box',expectedPackageCount='1',expectedPageType='PackageLabel_A4_4';
 globalThis.fetch=async(input,init)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  const method=init?.method??'GET',path=url.pathname;
  const body=typeof init?.body==='string'&&init.body.startsWith('{')?JSON.parse(init.body):null;
  if(url.hostname==='database.invalid'){
   if(path==='/auth/v1/user')return json({id:'user'});
   if(path.endsWith('/current_staff_id'))return json(staff);
   if(path.endsWith('/verify_amazon_cron_token'))return json(body.p_token==='valid-cron-token');
   if(path.endsWith('/staff'))return json({id:staff,is_active:true,role:'deliverer'});
   if(path.endsWith('/items'))return json([{id:itemId,sku:liveSku,asin,condition:'非常に良い',sales_channel:'FBA2',status:inventoryChanged?'販売済':'商品登録前',deliverer_id:'own'}]);
   if(path.endsWith('/item_sku_aliases'))return json([{sku,item_id:aliasOwner}]);
   if(path.endsWith('/fba_inbound_plans')){
    if(method==='PATCH'){equal(url.searchParams.get('revision'),'eq.'+plan.revision);plan={...plan,...body};}
    return json(plan);
   }
   if(path.endsWith('/publish_fba_inbound_items')){equal(body.p_items,[itemId]);published++;plan.fba_inbound_items[0].published_at='verified';return json(1);}
   throw new Error(path);
  }
  if(url.hostname==='api.amazon.com'){assert(String(init?.body).includes('refresh_token=fba2refresh'));return json({access_token:'for-fba2'});}
  if(url.hostname==='labels.s3.amazonaws.com')return new Response('%PDF-test');
  equal(url.hostname,'sellingpartnerapi-fe.amazon.com');
  equal(new Headers(init?.headers).get('x-amz-access-token'),'for-fba2');
  assert(/^\d{8}T\d{6}Z$/.test(new Headers(init?.headers).get('x-amz-date')??''),'SP-API requests include their UTC timestamp');
  remoteCalls++;requests.push({path,method,body});
  if(path.endsWith('/items/prepDetails')){
   if(method==='POST'){
    equal(body,{marketplaceId:market,mskuPrepDetails:[{msku:sku,prepCategory:'NONE',prepTypes:['ITEM_NO_PREP']}]});
    return json({operationId:'prep-op'},202);
   }
   equal(url.searchParams.getAll('mskus'),[plan.fba_inbound_items.map(item=>item.sku).join(',')]);
   const requested=url.searchParams.get('mskus')!.split(',');
   const prepTypes=prepCategory==='NONE'?(labelRequired?['ITEM_LABELING','ITEM_NO_PREP']:['ITEM_NO_PREP']):['ITEM_BUBBLEWRAP'];
   return json({mskuPrepDetails:prepCategory?requested.map(msku=>({msku,prepCategory,prepTypes})):[]});
  }
  if(path.endsWith('/inboundPlans')&&method==='POST'){
   equal(body.sourceAddress,senders.FBA2);
   equal(body.destinationMarketplaces,[market]);
   equal(body.items,[{msku:sku,quantity:1,prepOwner:labelRequired?'SELLER':'NONE',labelOwner:'SELLER'}]);
   if(failAfterCreate)throw new Error('response lost');
   return json({operationId:'create-op',inboundPlanId:'wf-test'},202);
  }
  if(path.includes('/operations/'))return json({operationStatus:'SUCCESS',operationProblems:prepRejected?[{severity:'ERROR',code:'PREP_REJECTED',message:'SKUの梱包を確認してください'}]:[]});
  if(path.endsWith('/packingOptions')&&method==='GET'){
   equal(url.searchParams.get('pageSize'),'20');
   if(packingReadRejected)return json({errors:[{code:'InvalidInput',message:'Packing options could not be read'}]},400);
   const token=url.searchParams.get('paginationToken');
   if(!token)return json({packingOptions:[{packingOptionId:'expired',status:'EXPIRED'}],pagination:{nextToken:'next-packing-page'}});
   equal(token,'next-packing-page');
   const option={packingOptionId:'packing',status:packingAccepted?'ACCEPTED':'OFFERED',packingGroups:['group'],fees:packingFees};
   return json({packingOptions:extraPackingChoice?[option,{...option,packingOptionId:'another'}]:[option]});
  }
  if(path.endsWith('/packingOptions')&&ambiguousPacking)throw new Error('response lost');
  if(path.endsWith('/packingOptions/packing/confirmation')){packingAccepted=true;throw new Error('confirmation response lost');}
  if(path.endsWith('/packingGroups/group/items'))return json({items:[{msku:sku,asin,quantity:1}]});
  if(path.endsWith('/packingInformation')){
   equal(plan.work.boxes,[editedBox]);
   const expected=plan.pending?.action==='resizeBoxes'?resizedBox:editedBox;
   equal(body.packageGroupings,[{packingGroupId:'group',boxes:[{contentInformationSource:'BOX_CONTENT_PROVIDED',
    dimensions:{length:expected.length,width:expected.width,height:expected.height,unitOfMeasurement:'CM'},weight:{value:expected.weight,unit:'KG'},quantity:1,items:[{msku:sku,quantity:1,prepOwner:labelRequired?'SELLER':'NONE',labelOwner:'SELLER'}]}]}]);
   if(boxResponse==='reject')return json({errors:[{code:'InvalidInput',message:'Rejected box'}]},400);
   if(boxResponse==='accept')return json({operationId:'box-op'},202);
   throw new Error('Box response lost');
  }
  if(path.endsWith('/wf-test/boxes'))return json({boxes:[{quantity:1,dimensions:{length:remoteBox.length,width:remoteBox.width,height:remoteBox.height,unitOfMeasurement:'CM'},
   weight:{value:remoteBox.weight,unit:'KG'},items:[{msku:sku,quantity:1}]}]});
  if(path.endsWith('/placementOptions')&&method==='GET'){
   equal(url.searchParams.get('pageSize'),'20');
   return json({placementOptions:[{placementOptionId:'placement',shipmentIds:[shipment],status:'OFFERED',fees:[]}]});
  }
  if(path.endsWith('/transportationOptions')&&method==='POST'){
   equal(body.shipmentTransportationConfigurations[0].readyToShipWindow.start,plan.work.shipDate+'T00:00:00.000Z');
   equal(plan.work.transport,undefined);
  }
  if(path.endsWith('/transportationOptions')&&method==='GET'){
   equal(url.searchParams.get('pageSize'),'20');
   equal(url.searchParams.get('placementOptionId'),'placement');
   return json({transportationOptions:[
    {transportationOptionId:'transport',shipmentId:shipment,carrier:{name:'配送会社',alphaCode:'YAMATO'},shippingMode:'GROUND_SMALL_PARCEL',shippingSolution:'USE_YOUR_OWN_CARRIER',preconditions:['CONFIRMED_DELIVERY_WINDOW']},
    {transportationOptionId:'pallet',shipmentId:shipment,carrier:{name:'ヤマト運輸'},shippingMode:'FREIGHT_LTL',shippingSolution:'USE_YOUR_OWN_CARRIER',preconditions:[]},
   ]});
  }
  if(path.endsWith('/'+shipment))return json({shipmentId:shipment,placementOptionId:'placement',status:received?'RECEIVING':'WORKING',
    shipmentConfirmationId:'FBA123',destination:{warehouseId:'TEST'}});
  if(path.endsWith('/deliveryWindowOptions')&&method==='GET')return json({deliveryWindowOptions:[{deliveryWindowOptionId:'window',startDate:'2030-01-03T00:00:00Z',endDate:'2030-01-05T00:00:00Z',validUntil:'2030-01-01T00:00:00Z'}]});
  if(path.endsWith('/'+shipment+'/boxes'))return json({boxes:[{boxId:'box',items:[{msku:sku}]}]});
  if(path.endsWith('/FBA123/labels')){
   equal(url.searchParams.get('PageType'),expectedPageType);
   equal(url.searchParams.get('NumberOfPackages'),expectedPackageCount);
   equal(url.searchParams.get('PackageLabelsToPrint'),expectedLabelIds);
   return json({payload:{DownloadURL:'https://labels.s3.amazonaws.com/test.pdf'}});
  }
  if(path.endsWith('/trackingDetails'))equal(body.trackingDetails.spdTrackingDetail.spdTrackingItems,[{boxId:'box',trackingId:'ABCD12345'}]);
  if(path.endsWith('/FBA123/items'))return json({payload:receiptPages==='single'
   ? {ItemData:[{SellerSKU:sku,QuantityReceived:received}]}
   : {ItemData:[],NextToken:'received-next'}});
  if(path==='/fba/inbound/v0/shipmentItems'){
   equal(url.searchParams.get('QueryType'),'NEXT_TOKEN');
   equal(url.searchParams.get('MarketplaceId'),market);
   equal(url.searchParams.get('NextToken'),'received-next');
   return json({payload:{ItemData:[
    {ShipmentId:'different-shipment',SellerSKU:sku,QuantityReceived:7},
    {ShipmentId:'FBA123',SellerSKU:sku,QuantityReceived:received},
   ],...(receiptPages==='repeated'?{NextToken:'received-next'}:{})}});
  }
  if(path==='/fba/inventory/v1/summaries')return json({payload:{inventorySummaries:[{sellerSku:sku,asin,inventoryDetails:{fulfillableQuantity:available}}]}});
  if(path.includes('/listings/2021-08-01/items/A3E7BXJWH9TP11/'))return json({sku,summaries:[{asin,marketplaceId:market,status:buyable?['BUYABLE']:['DISCOVERABLE']}]});
  if(method!=='GET')return json({operationId:'operation-id'},202);
  throw new Error(path);
 };
 async function send(action:string,fields:Record<string,unknown>={},status=200){
  const res=await handler(new Request('https://function.invalid',{method:'POST',headers:{authorization:'Bearer fixture'},
   body:JSON.stringify({action,id,revision:plan.revision,...fields})}));
  if(res.status!==status)throw new Error(action+' returned '+res.status+' '+await res.text());
  return res;
 }
 async function scheduled(action:string,status=200,token='valid-cron-token',revision=plan.revision){
  const res=await handler(new Request('https://function.invalid',{method:'POST',headers:{'x-amazon-cron-token':token},
   body:JSON.stringify({action,id,revision})}));
  if(res.status!==status)throw new Error(action+' returned '+res.status+' '+await res.text());
  return res;
 }
 async function step(action:string,stage:Plan['stage'],fields:Record<string,unknown>={}){
  await send(action,fields);assert(plan.pending?.op,action+' should persist the operation');
  await send('poll');equal(plan.stage,stage);equal(plan.pending,null);
 }
 try{
  staff='other';await send('get',{},404);equal(remoteCalls,0);staff='own';
  const extra={...plan.fba_inbound_items[0],item_id:'33730aa0-3333-4333-8333-333333333333',sku:'2471-AAAA-20261107-400'};
  plan.fba_inbound_items.push(extra);
  const prep=await (await send('checkPrep')).json();
  equal(prep.unset,[]);
  equal(prep.owners[extra.item_id],{prepOwner:'NONE',labelOwner:'SELLER'});
  plan.fba_inbound_items.pop();
  await send('saveBoxes',{boxes:[box,box]},422);equal(plan.work.boxes,undefined);
  await send('saveBoxes',{boxes:[box]});await send('saveBoxes',{boxes:[box],revision:0},409);
  failAfterCreate=true;await send('create',{},502);await send('create',{},409);
  equal(requests.filter(r=>r.path.endsWith('/inboundPlans')&&r.method==='POST').length,1);
  // Restore the draft to exercise the separate, opt-in automatic prep path.
  plan={...plan,pending:null};failAfterCreate=false;
  const writes=()=>requests.filter(r=>r.method==='POST').length;
  const before=writes();
  liveSku=sku.replace(/-400$/,'-450');aliasOwner='another-item';
  await send('create',{},422);equal(writes(),before);
  aliasOwner=itemId;
  prepCategory='FRAGILE';
  const review=await (await send('create',{autoPrep:true})).json();
  equal(review.prepReview.requirements[itemId],['FRAGILE','ITEM_BUBBLEWRAP']);
  equal(writes(),before);equal(plan.pending,null);
  prepCategory='';await send('create',{},422);equal(writes(),before);
  await send('create',{autoPrep:true});
  equal(plan.pending?.action,'setupPrep');equal(plan.pending?.createAfterPrep,true);equal(plan.pending?.op,'prep-op');
  await send('create',{autoPrep:true},409);await send('poll');equal(plan.pending?.op,'prep-op');equal(writes(),before+1);
  prepRejected=true;await send('poll');equal(plan.pending,null);equal(plan.stage,'draft');
  assert(plan.work.notice?.includes('2470')&&plan.work.notice?.includes('PREP_REJECTED'));equal(writes(),before+1);
  prepRejected=false;await send('create',{autoPrep:true});
  inventoryChanged=true;prepCategory='NONE';await send('poll');
  equal(plan.pending,null);equal(plan.stage,'draft');assert(plan.work.notice?.includes('商品の情報が変更'));equal(writes(),before+2);
  inventoryChanged=false;prepCategory='';await send('create',{autoPrep:true});
  prepCategory='NONE';labelRequired=true;
  await send('poll');equal(plan.pending?.action,'create');equal(plan.pending?.op,'create-op');equal(plan.amazon_id,'wf-test');
  await send('create',{autoPrep:true},409);await send('poll');equal(plan.stage,'created');equal(plan.pending,null);equal(writes(),before+4);
  ambiguousPacking=true;await send('packing',{},502);await send('packing',{},409);
  plan.pending!.at='2020-01-01T00:00:00Z';await send('recover');ambiguousPacking=false;
  await send('packing');
  const pendingPacking=plan.pending;
  assert(pendingPacking?.op);
  const writesBeforePackingRead=writes();
  packingReadRejected=true;await send('poll',{},502);equal(plan.pending,pendingPacking);equal(plan.stage,'created');
  packingReadRejected=false;await send('poll');equal(plan.pending,null);equal(plan.stage,'packing-options');
  equal(plan.work.packing?.map(row=>row.id),['packing']);equal(writes(),writesBeforePackingRead);
  await send('choosePacking',{option:'packing'},422);
  packingFees=[{value:{amount:500,code:'JPY'}}];await send('choosePacking',{option:'packing',automatic:true},422);
  packingFees=[{value:{amount:null,code:'JPY'}}];await send('choosePacking',{option:'packing',automatic:true},422);
  packingFees=[];extraPackingChoice=true;await send('choosePacking',{option:'packing',automatic:true},422);
  equal(writes(),writesBeforePackingRead);equal(plan.pending,null);
  extraPackingChoice=false;
  await send('choosePacking',{option:'packing',automatic:true},502);
  equal(plan.pending?.remote,'packing');equal(plan.pending?.op,undefined);
  await send('choosePacking',{option:'packing',automatic:true},409);
  plan.pending!.at='2020-01-01T00:00:00Z';await send('recover');
  equal(plan.stage,'packing-confirmed');equal(plan.pending,null);
  const writesBeforeBoxes=writes();equal(writesBeforeBoxes,writesBeforePackingRead+1);
  await send('boxes',{boxes:null},422);equal(writes(),writesBeforeBoxes);equal(plan.work.boxes,[box]);
  await send('boxes',{boxes:[editedBox],revision:plan.revision-1},409);equal(writes(),writesBeforeBoxes);
  await send('boxes',{boxes:[editedBox]},502);equal(plan.pending,null);equal(plan.work.boxes,[editedBox]);
  boxResponse='lost';await send('boxes',{},502);equal(plan.pending?.action,'boxes');equal(plan.pending?.op,undefined);
  await send('boxes',{boxes:[editedBox]},409);equal(writes(),writesBeforeBoxes+2);
  plan.pending!.at='2020-01-01T00:00:00Z';await send('recover',{},422);equal(plan.stage,'packing-confirmed');
  remoteBox=editedBox;await send('recover');equal(plan.stage,'packed');equal(plan.pending,null);equal(writes(),writesBeforeBoxes+2);
  await step('placements','placement-options');await step('transport','transport-options',{option:'placement',shipDate:'2030-01-01'});
  equal(plan.work.transport?.map(t=>[t.id,t.carrierCode]),[['transport','YAMATO']]);
  const originalQuote=plan.work.transport;
  const dimensions=[{length:resizedBox.length,width:resizedBox.width,height:resizedBox.height,weight:resizedBox.weight,items:['cannot-change-contents']}];
  await send('resizeBoxes',{dimensions:[]},422);
  boxResponse='reject';await send('resizeBoxes',{dimensions},502);
  equal(plan.stage,'transport-options');equal(plan.work.transport,originalQuote);equal(plan.work.boxes,[editedBox]);
  boxResponse='accept';await send('resizeBoxes',{dimensions});
  equal(plan.work.boxes,[editedBox]);equal(plan.pending?.boxes,[resizedBox]);
  await send('confirmPlacement',{options:['transport'],confirmed:true},409);
  await send('poll');equal(plan.stage,'packed');equal(plan.pending,null);equal(plan.work.boxes,[resizedBox]);
  equal(plan.work.placements,undefined);equal(plan.work.placement,undefined);equal(plan.work.transport,undefined);
  equal(plan.work.shipDate,'2030-01-01');
  await send('confirmPlacement',{options:['transport'],confirmed:true},409);
  await step('placements','placement-options');
  await step('transport','transport-options',{option:'placement',shipDate:'2030-01-02'});
  await send('confirmPlacement',{options:['transport']},422);
  const beforeCombined=structuredClone(plan);
  plan.work.transport=plan.work.transport?.map(t=>({...t,solution:'AMAZON_PARTNERED_CARRIER',quote:{amount:756,code:'JPY'},preconditions:[]}));
  const beforeClick=Date.now();
  await step('confirmPlacement','placement-confirmed',{options:['transport'],confirmed:true});
  const firstClick=plan.work.dispatchRequestedAt;
  assert(firstClick&&Date.parse(firstClick)>=beforeClick,'Combined completion request time is stored');
  await send('confirmTransport',{confirmed:true});
  equal(plan.work.dispatchRequestedAt,firstClick);
  assert(Date.parse(plan.pending!.at)>=Date.parse(firstClick!),'Second request cannot replace the first click');
  await send('poll');equal(plan.stage,'ready');equal(plan.work.dispatchRequestedAt,firstClick);
  plan=beforeCombined;
  await step('confirmPlacement','placement-confirmed',{options:['transport'],confirmed:true});
  equal(plan.work.dispatchRequestedAt,undefined);
  await send('resizeBoxes',{dimensions},409);
  await send('confirmTransport',{confirmed:true},422);
  await step('windows','placement-confirmed',{shipment});await step('chooseWindow','placement-confirmed',{shipment,option:'window'});
  await step('confirmTransport','ready',{confirmed:true});
  const revisionBeforePrint=plan.revision;
  equal(await (await send('label',{shipment})).text(),'%PDF-test');
  equal(plan.revision,revisionBeforePrint);assert(!plan.work.shipments?.[0].boxes);
  await send('refresh');
  equal(published,0);equal(plan.work.shipments?.[0].status,'WORKING');
  const printedShipment=plan.work.shipments![0];
  const savedBoxes=printedShipment.boxes!;
  printedShipment.boxes=[...savedBoxes,{id:'box-2',skus:[sku]}];
  expectedPackageCount='2';expectedLabelIds='box,box-2';
  equal(await (await send('label',{shipment})).text(),'%PDF-test');
  expectedLabelIds='box-2';
  equal(await (await send('label',{shipment,box:'box-2'})).text(),'%PDF-test');
  await send('label',{shipment,box:'not-in-shipment'},422);
  printedShipment.boxes=savedBoxes;
  const savedSelections=plan.work.selections!;
  plan.work.selections=savedSelections.map(s=>({...s,carrier:'Yamato',carrierCode:'YAMAT',solution:'AMAZON_PARTNERED_CARRIER'}));
  expectedPackageCount='1';expectedLabelIds='box';expectedPageType='PackageLabel_A4_2_YAMATO';
  equal(await (await send('label',{shipment})).text(),'%PDF-test');
  equal(await (await send('label',{shipment,box:'box'})).text(),'%PDF-test');
  plan.work.selections=savedSelections;
  await send('tracking',{shipment,tracking:{box:'ABCD12345'}},422);
  await step('tracking','ready',{shipment,confirmed:true,tracking:{box:'ABCD12345'}});
  const callsBeforeScheduled=remoteCalls;
  await scheduled('refresh',401,'bad-token');
  await scheduled('create',400);
  await scheduled('refresh',409,'valid-cron-token',plan.revision-1);
  equal(remoteCalls,callsBeforeScheduled);
  plan.fba_inbound_items.push(extra);
  received=1;await scheduled('refresh');equal(published,0);equal(plan.received_at,null);
  plan.fba_inbound_items.pop();
  available=1;await scheduled('refresh');equal(published,0);
  const receivedAt=plan.received_at;assert(receivedAt,'Confirmed receipt hides the plan even when the listing is not buyable');
  buyable=true;receiptPages='repeated';await scheduled('refresh',502);equal(published,0);
  receiptPages='paged';const result=await scheduled('refresh');equal(await result.json(),{refreshed:true,published:1});equal(published,1);
  await send('refresh');equal(published,1);equal(plan.received_at,receivedAt);
 }finally{
  globalThis.fetch=original;for(const key of Object.keys(env))Deno.env.delete(key);
 }
});

Deno.test('dangerous goods without a receiving warehouse are identified by FNSKU and removed from the draft',async()=>{
 const original=globalThis.fetch;
 const env:Record<string,string>={SUPABASE_URL:'https://database.invalid',SUPABASE_ANON_KEY:'anon',SUPABASE_SERVICE_ROLE_KEY:'service',
  AMAZON_2_LWA_CLIENT_ID:'fba2',AMAZON_2_LWA_CLIENT_SECRET:'secret',AMAZON_2_LWA_REFRESH_TOKEN:'fba2refresh',AMAZON_2_SELLER_ID:'A3E7BXJWH9TP11'};
 for(const [key,value] of Object.entries(env))Deno.env.set(key,value);
 const other='33730aa0-3333-4333-8333-333333333333',otherSku='2540-AALL-20261127-909';
 let plan:Plan={id,account:'FBA2',name:'担当者2026/12/2',staff_id:'own',stage:'draft',revision:3,created_at:'',amazon_id:null,pending:null,
  work:{notice:'FBA_INB_0244：ERROR: No fulfillment centers are currently available to receive the total quantity of dangerous goods units in this shipment. [fnskuList: X001F9X4PD]',
   boxes:[{length:52,width:39,height:29,weight:15,items:[itemId,other]}],owners:{[itemId]:{prepOwner:'SELLER',labelOwner:'SELLER'},[other]:{prepOwner:'SELLER',labelOwner:'SELLER'}}},
  fba_inbound_items:[{item_id:itemId,sku,asin,title:'商品',condition:'非常に良い',sales_channel:'FBA2'},{item_id:other,sku:otherSku,asin,title:'別の商品',condition:'非常に良い',sales_channel:'FBA2'}]};
 let deleted='';
 globalThis.fetch=async(input,init)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  const method=init?.method??'GET',path=url.pathname;
  const body=typeof init?.body==='string'&&init.body.startsWith('{')?JSON.parse(init.body):null;
  if(url.hostname==='database.invalid'){
   if(path==='/auth/v1/user')return json({id:'user'});
   if(path.endsWith('/current_staff_id'))return json('own');
   if(path.endsWith('/staff'))return json({id:'own',is_active:true,role:'deliverer'});
   if(path.endsWith('/fba_inbound_plans')){
    if(method==='PATCH'){equal(url.searchParams.get('revision'),'eq.'+plan.revision);plan={...plan,...body};}
    return json(plan);
   }
   if(path.endsWith('/remove_fba_inbound_draft_items')){
    equal([body.p_plan,body.p_revision],[id,plan.revision]);
    deleted=body.p_items.join(',');
    plan={...plan,revision:plan.revision+1,work:body.p_work,fba_inbound_items:plan.fba_inbound_items.filter(item=>!body.p_items.includes(item.item_id))};
    return json(true);
   }
   throw new Error(path);
  }
  if(url.hostname==='api.amazon.com')return json({access_token:'for-fba2'});
  equal(path,'/fba/inventory/v1/summaries');
  equal(url.searchParams.get('sellerSkus'),sku+','+otherSku);
  return json({payload:{inventorySummaries:[{sellerSku:sku,fnSku:'X001AAAAAA'},{sellerSku:otherSku,fnSku:'X001F9X4PD'}]}});
 };
 const send=async(action:string,fields:Record<string,unknown>={},status=200)=>{
  const res=await handler(new Request('https://function.invalid',{method:'POST',headers:{authorization:'Bearer fixture'},
   body:JSON.stringify({action,id,revision:plan.revision,...fields})}));
  if(res.status!==status)throw new Error(action+' returned '+res.status+' '+await res.text());
 };
 try{
  await send('findHazmat');equal(plan.work.hazmat,[other]);
  await send('removeItems',{items:[itemId,other]},422);
  await send('removeItems',{items:['44740aa0-4444-4444-8444-444444444444']},422);
  await send('removeItems',{items:[other]});
  assert(deleted.includes(other)&&!deleted.includes(itemId),'only the dangerous goods item leaves the draft');
  equal(plan.fba_inbound_items.map(item=>item.item_id),[itemId]);
  equal(plan.work.boxes,[{length:52,width:39,height:29,weight:15,items:[itemId]}]);
  equal(Object.keys(plan.work.owners??{}),[itemId]);
  assert(!plan.work.notice&&!plan.work.hazmat,'the old Amazon error is cleared for the next attempt');
 }finally{
  globalThis.fetch=original;for(const key of Object.keys(env))Deno.env.delete(key);
 }
});
