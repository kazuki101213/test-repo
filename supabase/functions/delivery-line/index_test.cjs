const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),{test}=require('node:test'),assert=require('node:assert/strict'),{webcrypto,createHmac}=require('node:crypto');
function load(source,extra={}) {
 const context={exports:{},crypto:webcrypto,TextEncoder,Uint8Array,atob,URL,Date,AbortSignal,Request,Response,console,...extra};
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
 return context.exports;
}
const validation=load(fs.readFileSync(__dirname+'/validation.ts','utf8'));
function fixture({auth=true,active=true,role='deliverer',configured=true,linked=true,botStatus=200,rows=[],pushStatus=200,prepare=true,mediaFail=false,enabled=true,photoSelectionFail=false,invoiceRows=[],invoiceRecipients={},groupNeeds=null,groupFail=false,destination={},line={},reserve=null}={}) {
 const state={rpc:[],calls:[]};let handler;
 const client={auth:{getUser:async()=>({data:{user:auth?{id:'self'}:null}})},from(table){const query={select(){return query;},eq(field,value){state.lastFilter={table,field,value};return query;},maybeSingle:async()=>({data:table==='profiles'?{staff_id:'own-staff'}:table==='staff'?{id:'own-staff',role,is_active:active}:table==='delivery_line_settings'?{enabled}:linked?{linked_at:'2026-10-24',blocked:false}:null,error:null})};return query;},rpc:async(name,args)=>{state.rpc.push({name,args});return {data:name==='delivery_push_config'?{delivery_push_dispatch_token:'private-dispatch'}:name==='claim_delivery_line'?rows:name==='prepare_delivery_line_message'?prepare:name==='record_staff_bid_report'?'2026-12-28T08:40:00Z':name==='handle_delivery_line_event',error:null};}};
 const shippingRpc=client.rpc;
 client.rpc=async(name,args)=>{
  if(name==='line_destination'){state.rpc.push({name,args});return{data:{sentTo:null,user:args.p_kind==='invoice'?invoiceRecipients[args.p_id]:'U'+'1'.repeat(32),group:null,...destination},error:null};}
  if(name==='fix_line_destination'){state.rpc.push({name,args});return{data:args.p_to,error:null};}
  if(name==='refuse_line_group'){state.rpc.push({name,args});return{data:'11111111-2222-4333-8444-555555555555',error:null};}
  if(name==='line_group_staff_candidate'){state.rpc.push({name,args});return{data:line.candidate?[line.candidate]:[],error:null};}
  if(name==='live_line_groups'){state.rpc.push({name,args});return{data:line.groups||[],error:null};}
  if(name==='bind_line_group'||name==='count_line_group'){state.rpc.push({name,args});return{data:true,error:null};}
  if(name==='claim_staff_line_notice'){state.rpc.push({name,args});return{data:line.notices||[],error:null};}
  if(name==='staff_line_notice_recipient'){state.rpc.push({name,args});return{data:'U'+'1'.repeat(32),error:null};}
  if(name==='finish_staff_line_notice'){state.rpc.push({name,args});return{data:null,error:null};}
  if(name==='record_line_group_event'||name==='name_line_group'){state.rpc.push({name,args});return groupFail?{data:null,error:Error('fixture database unavailable')}:{data:groupNeeds,error:null};}
  if(name==='claim_invoice_approval_line'||name==='invoice_approval_line_recipient'||name==='finish_invoice_approval_line'){
   state.rpc.push({name,args});
   return {data:name==='claim_invoice_approval_line'?invoiceRows:name==='invoice_approval_line_recipient'?invoiceRecipients[args.p_invoice]:null,error:null};
  }
  return shippingRpc(name,args);
 };
 const source=fs.readFileSync(__dirname+'/index.ts','utf8').replace('quotaReserve = null as',`quotaReserve = ${reserve} as`).replace(/^import [^\r\n]*(?:\r?\n|$)/gm,'');
 load(source,{...validation,QRCode:{},selectLinePhotos:async()=>{state.photoSelectionCalls=(state.photoSelectionCalls||0)+1;if(photoSelectionFail)throw Error('temporary AI failure');return{processed:0};},prepareShippingMedia:async({media})=>{if(mediaFail)throw Error('fixture media unavailable');return media;},createClient:()=>client,fetch:async(url,init)=>{state.calls.push({url,init});if(url.endsWith('/push')&&pushStatus===0)throw Error('network response lost');if(url.endsWith('/message/quota'))return line.quotaFail?new Response('',{status:500}):Response.json({type:'limited',value:200});if(url.endsWith('/quota/consumption'))return Response.json({totalUsage:line.used??0});if(url.endsWith('/members/count'))return Response.json({count:line.count??2});if(url.includes('/bot/group/')&&url.includes('/member/')&&line.member===false)return new Response('',{status:404});if(url.endsWith('/push')&&line.groupStatus&&JSON.parse(init.body).to.startsWith('C'))return new Response('',{status:line.groupStatus});return Response.json(url.includes('/bot/group/')?{groupName:'グループ',displayName:'表示名'}:url.endsWith('/info')?{basicId:'@fixture',displayName:'Fixture'}:{},{status:url.endsWith('/info')?botStatus:url.endsWith('/push')?pushStatus:200});},Deno:{env:{get:name=>name==='LINE_CHANNEL_SECRET'?'fixture-secret':name==='LINE_CHANNEL_ACCESS_TOKEN'?(configured?'fixture-token':undefined):undefined},serve:fn=>handler=fn}});
 const request=(action,headers={})=>handler(new Request('https://fixture.invalid/delivery-line',{method:'POST',headers:{Origin:validation.deliveryOrigin,Authorization:'Bearer fixture',...headers},body:JSON.stringify({action,staffId:'someone-else'})}));
 async function webhook(events,{sign=true,change=false}={}){let body=JSON.stringify({events});const signature=createHmac('sha256','fixture-secret').update(body).digest('base64');if(change)body+=' ';return handler(new Request('https://fixture.invalid/delivery-line/webhook',{method:'POST',headers:sign?{'x-line-signature':signature}:{},body}));}
 return{state,request,webhook};
}
test('LINE HMAC verifies exact bytes and rejects missing/tampered signatures',async()=>{
 const raw='{"events":[]}';const signature=createHmac('sha256','secret').update(raw).digest('base64');
 assert(await validation.validSignature(raw,signature,'secret'));assert(!await validation.validSignature(raw+' ',signature,'secret'));assert(!await validation.validSignature(raw,null,'secret'));assert(!await validation.validSignature(raw,'invalid','secret'));
 for(const options of [{sign:false},{change:true}]){const f=fixture();assert.equal((await f.webhook([],options)).status,401);assert.equal(f.state.rpc.length,0);}
});
test('Only active authenticated delivery staff can issue, inspect or unlink their own binding',async()=>{
 for(const opts of [{auth:false},{active:false},{role:'unknown'}])for(const action of ['status','issue','unlink']){const f=fixture(opts);assert([401,403].includes((await f.request(action)).status));assert.equal(f.state.rpc.length,0);}
 const purchaser=fixture({role:'purchaser'});
 for(const action of ['status','issue','unlink']){
  const result=await purchaser.request(action,{Origin:'https://bussan-delivery.vercel.app'});
  assert.equal(result.status,200);
  assert.equal(result.headers.get('access-control-allow-origin'),'https://bussan-delivery.vercel.app');
 }
 assert.equal(purchaser.state.rpc[0].args.p_staff,'own-staff');
 const f=fixture();assert.equal((await f.request('issue',{Origin:'https://evil.invalid'})).status,403);
 const issued=await (await f.request('issue')).json();assert(/^連携 [a-f0-9]{32}$/.test(issued.message));assert.equal(f.state.rpc[0].args.p_staff,'own-staff');assert.notEqual(f.state.rpc[0].args.p_hash,issued.message.slice(3));assert.equal(f.state.rpc[0].args.p_hash.length,64);
 const status=await (await f.request('status')).json();assert(status.linked);assert(status.configured);assert.equal(status.officialUrl,'https://line.me/R/ti/p/%40fixture');assert(!('line_user_id' in status));
 await f.request('unlink');assert.equal(f.state.rpc.at(-1).args.p_staff,'own-staff');
 assert.equal((await fixture({configured:false}).request('issue')).status,503);
});
test('Only signed one-to-one link text is consumed; group messages never bind staff',async()=>{
 const base={webhookEventId:'fixture-event',timestamp:Date.now(),type:'message',replyToken:'fixture-reply',source:{type:'user',userId:'U'+'a'.repeat(32)},message:{type:'text',text:'連携 '+'b'.repeat(32)}};
 const f=fixture();assert.equal((await f.webhook([{...base,source:{...base.source,type:'group'}}])).status,200);assert.equal(f.state.rpc.length,0);
 await f.webhook([{...base,timestamp:Date.now()-90000000}]);assert.equal(f.state.rpc.length,0);
 await f.webhook([base]);assert.equal(f.state.rpc[0].args.p_hash,await validation.hashCode('b'.repeat(32)));assert.equal(f.state.calls.length,1);assert(f.state.calls[0].url.endsWith('/reply'));
 await f.webhook([{...base,type:'unfollow'}]);assert.equal(f.state.rpc.at(-1).args.p_kind,'unfollow');
});
test('Shipping bundles exact requested text and three images; incomplete media cannot send',()=>{
 const p={itemId:'afc5bc0f-677e-4c03-b8ff-5aa806ef129b',serial:'2392',sku:'2392-EEMM-20261002-591',supplierUrl:'https://auctions.yahoo.co.jp/jp/auction/c1236938625',images:['whole','model','code'].map(x=>'https://fixture.invalid/'+x+'.png')};
 const messages=validation.shippingMessages(p);assert.equal(messages.length,4);assert.equal(messages[0].text,`発送お願いします。\n【2392】\n${p.sku}\n［仕入れ先］${p.supplierUrl}\n［納品アプリ］${validation.deliveryOrigin}/?itemId=${p.itemId}`);
 assert(messages.slice(1).every(x=>x.type==='image'));assert.throws(()=>validation.shippingMessages({...p,images:[]}));assert.throws(()=>validation.shippingMessages({...p,supplierUrl:'javascript:alert(1)'}));assert.throws(()=>validation.shippingMessages({...p,images:['http://a','https://b','https://c']}));
 assert.equal(validation.dispatchState(409),'sent');assert.equal(validation.dispatchState(500),'pending');assert.equal(validation.dispatchState(400),'failed');
});
test('Missing supplier URL omits that line but preserves exact item and three photos',()=>{
 const payload={itemId:'e6d0e28b-f6eb-46d1-998a-3581ba232401',serial:'2346B',sku:'2346B-AALL-20260927-0',supplierUrl:null,images:['front','model','code'].map(x=>'https://fixture.invalid/'+x+'.jpg')};
 const messages=validation.shippingMessages(payload);assert.equal(messages.length,4);assert(messages[0].text.includes('【2346b】'));assert(messages[0].text.includes('?itemId='+payload.itemId));assert(!messages[0].text.includes('［仕入れ先］'));assert.throws(()=>validation.shippingMessages({...payload,supplierUrl:''}));assert.throws(()=>validation.shippingMessages({...payload,supplierUrl:'https://unexpected.invalid/item'}));
});

test('Yahoo Fleamarket purchase links survive dispatch with the original item and retry key',async()=>{
 const payload={itemId:'f076528b-da2d-44e2-8a61-c49002e3bff6',serial:'2118a',sku:'2118a-AAII-18991230-1200',supplierUrl:'https://paypayfleamarket.yahoo.co.jp/item/z657512394',images:['front','model','code'].map(x=>'https://fixture.invalid/'+x+'.png')};
 const retryKey='a0cb5c8e-e286-4919-9081-2e571260ac11';
 const row={id:'10b4980a-22db-4b59-9b30-49ab2e431282',lease:'fixture-lease',eligible:true,recipient:'fixture-recipient',payload:{...payload,lineRetryKey:retryKey}};
 const f=fixture({rows:[row]});await f.request('dispatch',{'x-delivery-dispatch':'private-dispatch'});
 const push=f.state.calls.find(x=>x.url.endsWith('/push'));assert(push,'Yahoo Fleamarket purchase must not stop before LINE push');
 const sent=JSON.parse(push.init.body);assert.equal(sent.messages.length,4);assert(sent.messages[0].text.includes('［仕入れ先］'+payload.supplierUrl));assert.equal(push.init.headers['X-Line-Retry-Key'],retryKey);
 assert.equal(f.state.rpc.findLast(x=>x.name==='finish_delivery_line').args.p_state,'sent');
 for(const supplierUrl of ['https://paypayfleamarket.yahoo.co.jp.evil.invalid/item/z657512394','http://paypayfleamarket.yahoo.co.jp/item/z657512394'])assert.throws(()=>validation.shippingMessages({...payload,supplierUrl}));
});
test('Private connection check never sends messages or exposes credentials; invalid token disables registration',async()=>{
 const f=fixture();assert.equal((await f.request('connection')).status,401);assert.equal(f.state.calls.length,0);
 const result=await (await f.request('connection',{'x-delivery-dispatch':'private-dispatch'})).json();
 assert(result.verified);assert.equal(result.displayName,'Fixture');assert(!JSON.stringify(result).includes('fixture-token'));assert(f.state.calls.every(x=>x.url.endsWith('/info')));
 const invalid=fixture({botStatus:401});const status=await (await invalid.request('status')).json();assert.equal(status.configured,false);assert.equal(status.officialUrl,null);
});


test('Dispatch preserves retry key/body, handles accepted duplicate and retries network/server limits only',async()=>{
 const payload={itemId:'afc5bc0f-677e-4c03-b8ff-5aa806ef129b',serial:'2392',sku:'2392-EEMM-20261002-591',supplierUrl:'https://auctions.yahoo.co.jp/jp/auction/c1236938625',images:['front','model'].map(x=>'https://fixture.invalid/'+x+'.jpg'),withoutBarcode:'size_unset'};
 const retryKey='c8b8391d-b7b2-4de8-a62e-e910410bf7b9';
 const row={id:'e7ec5622-fef2-4d58-a7a9-9b53e10c2799',lease:'fixture-lease',eligible:true,recipient:'fixture-recipient',payload:{...payload,lineRetryKey:retryKey}};
 for(const [status,state]of[[200,'sent'],[409,'sent'],[429,'pending'],[503,'pending'],[400,'failed'],[0,'pending']]){
  const f=fixture({rows:[row],pushStatus:status});const result=await f.request('dispatch',{'x-delivery-dispatch':'private-dispatch'});assert.equal(result.status,200);
  const push=f.state.calls.find(x=>x.url.endsWith('/push'));assert(push);assert.equal(push.init.headers['X-Line-Retry-Key'],retryKey);assert.equal(JSON.parse(push.init.body).messages.length,3);
  assert.equal(f.state.rpc.findLast(x=>x.name==='finish_delivery_line').args.p_state,state);
  const before=push.init.body;await f.request('dispatch',{'x-delivery-dispatch':'private-dispatch'});const repeated=f.state.calls.filter(x=>x.url.endsWith('/push')).at(-1);assert.equal(repeated.init.body,before);assert.equal(repeated.init.headers['X-Line-Retry-Key'],retryKey);
 }
});
test('Dispatch stops after trade/assignee recheck, media failure or disabled setting without LINE push',async()=>{
 const row={id:'fixture',lease:'fixture',eligible:true,recipient:'fixture',payload:{media:{}}};
 for(const options of[{rows:[{...row,eligible:false}]},{rows:[row],prepare:false},{rows:[row],mediaFail:true},{rows:[row],enabled:false}]){
  const f=fixture(options);assert.equal((await f.request('dispatch',{'x-delivery-dispatch':'private-dispatch'})).status,200);assert(!f.state.calls.some(x=>x.url.endsWith('/push')));
 }
});
test('A missing stored retry key never produces a misleading sent result',async()=>{
 const payload={itemId:'afc5bc0f-677e-4c03-b8ff-5aa806ef129b',serial:'2392',sku:'2392-EEMM-20261002-591',supplierUrl:null,images:['front','model','code'].map(x=>'https://fixture.invalid/'+x+'.jpg')};
 const row={id:'e7ec5622-fef2-4d58-a7a9-9b53e10c2799',lease:'fixture-lease',eligible:true,recipient:'fixture-recipient',payload};
 const f=fixture({rows:[row]});await f.request('dispatch',{'x-delivery-dispatch':'private-dispatch'});
 assert(!f.state.calls.some(x=>x.url.endsWith('/push')));
 assert.equal(f.state.rpc.findLast(x=>x.name==='finish_delivery_line').args.p_state,'failed');
});

test('Listing photo recovery is not available through a user or public request',async()=>{
 const f=fixture();assert.equal((await f.request('recover-listing-photo-files')).status,401);assert(!f.state.calls.some(x=>x.url.endsWith('/push')));
});

test('Photo auto selection is private, cannot send by itself, and its failure never stops dispatch',async()=>{
 const denied=fixture();assert.equal((await denied.request('select-line-photos')).status,401);assert(!denied.state.photoSelectionCalls);
 const allowed=fixture();assert.equal((await allowed.request('select-line-photos',{'x-delivery-dispatch':'private-dispatch'})).status,200);assert.equal(allowed.state.photoSelectionCalls,1);assert(!allowed.state.calls.some(x=>x.url.endsWith('/push')));
 const payload={automatic:true,itemId:'afc5bc0f-677e-4c03-b8ff-5aa806ef129b',serial:'2392',sku:'2392-EEMM-20261002-591',supplierUrl:null,images:[]};
 const f=fixture({photoSelectionFail:true,rows:[{id:'fixture',lease:'fixture',eligible:true,recipient:'fixture',payload:{...payload,lineRetryKey:'2768b1fd-64d5-4c3c-a9b7-9a9ad6a20d9c'}}]});
 assert.equal((await f.request('dispatch',{'x-delivery-dispatch':'private-dispatch'})).status,200);assert(f.state.calls.some(x=>x.url.endsWith('/push')));
});

test('Automatic media failure stays pending without sending an incomplete request',async()=>{
 const media={automatic:true,itemId:'afc5bc0f-677e-4c03-b8ff-5aa806ef129b',serial:'2392',sku:'2392-EEMM-20261002-591',supplierUrl:null,photoPaths:['one.jpg'],codeOperationId:'code'};
 const retryKey='2768b1fd-64d5-4c3c-a9b7-9a9ad6a20d9c';
 const row={id:'e7ec5622-fef2-4d58-a7a9-9b53e10c2799',lease:'fixture-lease',eligible:true,recipient:'fixture-recipient',payload:{media,lineRetryKey:retryKey}};
 const f=fixture({rows:[row],mediaFail:true});
 await f.request('dispatch',{'x-delivery-dispatch':'private-dispatch'});
 assert(!f.state.calls.some(x=>x.url.endsWith('/push')));
 const finish=f.state.rpc.findLast(x=>x.name==='finish_delivery_line');
 assert.equal(finish.args.p_state,'pending');
 assert.equal(finish.args.p_status,null);
});

test('Invoice dispatch sends each approved amount and protected link only to its verified recipient',async()=>{
 const a={invoice_id:'872a63bb-6095-43af-98be-7fb1a0623ac4',lease:'lease-a',retry_key:'63004842-ad1d-4d5c-8c57-6556d9ba98ae',staff_name:'担当者A',billing_month:'2026-10',total:21970};
 const b={invoice_id:'d55a612b-c7cd-4b4e-8c34-e7f1d17fa730',lease:'lease-b',retry_key:'ed0298e4-47a2-4206-82cc-7f6c48be1d86',staff_name:'担当者B',billing_month:'2026-10',total:18838};
 const recipients={[a.invoice_id]:'U'+'a'.repeat(32),[b.invoice_id]:'U'+'b'.repeat(32)};
 const auth={'x-delivery-dispatch':'private-dispatch'};
 const f=fixture({invoiceRows:[a,b],invoiceRecipients:recipients,enabled:false,pushStatus:409});
 assert.equal((await f.request('dispatch-invoice-approvals')).status,401);
 assert.equal(f.state.calls.length,0);
 const result=await (await f.request('dispatch-invoice-approvals',auth)).json();
 assert.deepEqual(result,{processed:2,sent:2});
 assert.equal(f.state.calls.length,2);
 for(const [index,row] of [a,b].entries()){
  const request=f.state.calls[index].init;
  const body=JSON.parse(request.body);
  assert.equal(body.to,recipients[row.invoice_id]);
  assert.equal(body.messages.length,1);
  const text=body.messages[0].text;
  assert(text.startsWith(row.staff_name));
  assert(text.includes('承認金額 ¥'+row.total.toLocaleString('ja-JP')));
  const link=new URL(text.split('［請求書を確認］')[1]);
  assert.equal(link.origin,validation.deliveryOrigin);
  assert.equal(link.searchParams.get('invoiceId'),row.invoice_id);
  assert.equal(link.searchParams.get('invoiceMonth'),row.billing_month);
  assert.equal(request.headers['X-Line-Retry-Key'],row.retry_key);
 }
 assert(f.state.rpc.filter(call=>call.name==='finish_invoice_approval_line').every(call=>call.args.p_state==='sent'));
 const missing=fixture({invoiceRows:[a],invoiceRecipients:{}});
 await missing.request('dispatch-invoice-approvals',auth);
 assert.equal(missing.state.calls.length,0);
 assert.equal(missing.state.rpc.at(-1).args.p_state,'pending');
 const timeout=fixture({invoiceRows:[a],invoiceRecipients:recipients,pushStatus:0});
 await timeout.request('dispatch-invoice-approvals',auth);
 await timeout.request('dispatch-invoice-approvals',auth);
 assert.equal(timeout.state.calls[0].init.body,timeout.state.calls[1].init.body);
 assert.equal(timeout.state.calls[0].init.headers['X-Line-Retry-Key'],timeout.state.calls[1].init.headers['X-Line-Retry-Key']);
 assert.equal(timeout.state.rpc.at(-1).args.p_state,'pending');
});

test('Invoice approval goes only to the bound group, or only to the person when the group cannot be used',async()=>{
 const row={invoice_id:'872a63bb-6095-43af-98be-7fb1a0623ac4',lease:'lease-a',retry_key:'63004842-ad1d-4d5c-8c57-6556d9ba98ae',staff_name:'担当者A',billing_month:'2026-10',total:21970};
 const user='U'+'a'.repeat(32),group='C'+'a'.repeat(32);
 for(const [line,expected] of [[{},[group]],[{used:199},[group]],[{member:false},[user]],[{groupStatus:403},[group,user]]]){
  const f=fixture({invoiceRows:[row],invoiceRecipients:{[row.invoice_id]:user},destination:{group},line});
  await f.request('dispatch-invoice-approvals',{'x-delivery-dispatch':'private-dispatch'});
  assert.deepEqual(f.state.calls.filter(call=>call.url.endsWith('/push')).map(call=>JSON.parse(call.init.body).to),expected);
  assert.deepEqual({...f.state.rpc.find(call=>call.name==='fix_line_destination').args},{p_kind:'invoice',p_id:row.invoice_id,p_lease:'lease-a',p_to:expected[0]});
  assert.equal(f.state.rpc.at(-1).args.p_state,'sent');
 }
});

test('Invoice approval adds the stalled-items list as a second message only when there is one',async()=>{
 const base={invoice_id:'872a63bb-6095-43af-98be-7fb1a0623ac4',lease:'lease-a',retry_key:'63004842-ad1d-4d5c-8c57-6556d9ba98ae',staff_name:'担当者A',billing_month:'2026-10',total:21970};
 const list=['お疲れさまです。','管理アプリで、作業が止まっている品物をまとめました。','','検品中（1件）','　BDZ-ZW1700、2541（6日）','','よろしくお願いいたします。'].join('\n');
 const withList=validation.invoiceApprovalMessages({...base,stalled_text:list});
 assert.equal(withList.length,2);
 assert(withList[0].text.includes('請求書を承認しました'));
 assert.equal(withList[1].text,list);
 for(const empty of [null,undefined,'','  '])assert.equal(validation.invoiceApprovalMessages({...base,stalled_text:empty}).length,1);
 const auth={'x-delivery-dispatch':'private-dispatch'};
 const f=fixture({invoiceRows:[{...base,stalled_text:list}],invoiceRecipients:{[base.invoice_id]:'U'+'a'.repeat(32)}});
 await f.request('dispatch-invoice-approvals',auth);
 const body=JSON.parse(f.state.calls[0].init.body);
 assert.equal(body.messages.length,2);
 assert.equal(body.messages[1].text,list);
});

test('Fixed bid report text from a signed one-to-one chat is recorded once and answered',async()=>{
 assert.equal(validation.bidReportKind(' 入札開始 '),'start');assert.equal(validation.bidReportKind('入札　終了'),'end');
 for(const text of ['入札始めます','入札開始しました','入札','',null,'入札開始'.repeat(10)])assert.equal(validation.bidReportKind(text),null);
 assert.equal(validation.bidReportReply('start',new Date('2026-12-28T08:40:00Z')),'入札開始を記録しました（12/28 17:40）。');
 const at=Date.now();
 const base={webhookEventId:'bid-event',timestamp:at,type:'message',replyToken:'fixture-reply',source:{type:'user',userId:'U'+'c'.repeat(32)},message:{type:'text',text:'入札開始'}};
 
 const f=fixture();await f.webhook([base]);
 const call=f.state.rpc.find(x=>x.name==='record_staff_bid_report');
 assert(call);assert.equal(call.args.p_kind,'start');assert.equal(call.args.p_event,'bid-event');assert.equal(call.args.p_at,new Date(at).toISOString());
 assert(!f.state.rpc.some(x=>x.name==='handle_delivery_line_event'),'Bid text must not be treated as a link code');
 assert(f.state.calls.some(x=>x.url.endsWith('/reply')&&JSON.parse(x.init.body).messages[0].text.startsWith('入札開始を記録しました')));
 const other=fixture();await other.webhook([{...base,message:{type:'text',text:'入札始めます'}}]);assert(!other.state.rpc.some(x=>x.name==='record_staff_bid_report'));
});

test('Group conversation is saved without any push; names come from LINE; staff links stay one-to-one',async()=>{
 const group='C'+'d'.repeat(32),user='U'+'e'.repeat(32),at=Date.now();
 const base={webhookEventId:'group-event',timestamp:at,type:'message',replyToken:'fixture-reply',source:{type:'group',groupId:group,userId:user},message:{id:'5001',type:'text',text:'こんにちは'}};
 const f=fixture({groupNeeds:{group:true,member:true}});
 assert.equal((await f.webhook([base])).status,200);
 assert.deepEqual(f.state.rpc.map(x=>x.name),['record_line_group_event','name_line_group','count_line_group','line_group_staff_candidate','name_line_group']);
 assert.equal(JSON.stringify(f.state.rpc[0].args),JSON.stringify({p_group:group,p_at:new Date(at).toISOString(),p_user:user,p_message:'5001',p_type:'text',p_body:'こんにちは',p_kind:'message'}));
 assert(f.state.calls.every(x=>(x.init.method||'GET')==='GET'));
 const known=fixture();await known.webhook([base]);assert.equal(known.state.rpc.length,1);assert.equal(known.state.calls.length,0);
 const link=fixture();await link.webhook([{...base,message:{id:'5002',type:'text',text:'連携 '+'b'.repeat(32)}}]);assert.deepEqual(link.state.rpc.map(x=>x.name),['record_line_group_event']);assert.equal(link.state.rpc[0].args.p_body,null);
 const body=message=>validation.groupEvent({...base,message}).p_body;
 assert.equal(body({id:'1',type:'image'}),null);assert.equal(body({id:'1',type:'file',fileName:'明細.pdf'}),'明細.pdf');
 assert.equal(validation.groupEvent({...base,type:'unsend',unsend:{messageId:'5001'}}).p_kind,'unsend');
 for(const type of ['join','leave'])assert.equal(validation.groupEvent({timestamp:at,type,source:{type:'group',groupId:group}}).p_kind,type);
 assert.equal(validation.groupEvent({...base,source:{type:'user',userId:user}}),null);assert.equal(validation.groupEvent({...base,source:{type:'room',roomId:'R'+'d'.repeat(32),userId:user}}),null);
 const old=fixture();await old.webhook([{...base,timestamp:at-90000000}]);assert.equal(old.state.rpc.length,0);
 const unsigned=fixture();assert.equal((await unsigned.webhook([base],{sign:false})).status,401);assert.equal(unsigned.state.rpc.length,0);
});

test('Bid reports in a group are recorded for the sender and answered with a free reply, never a push',async()=>{
 const group='C'+'d'.repeat(32),user='U'+'c'.repeat(32);
 const base={webhookEventId:'group-bid',timestamp:Date.now(),type:'message',replyToken:'fixture-reply',source:{type:'group',groupId:group,userId:user},message:{id:'7001',type:'text',text:'入札開始'}};
 const f=fixture();await f.webhook([base]);
 assert.deepEqual(f.state.rpc.map(x=>x.name),['record_line_group_event','record_staff_bid_report']);assert.equal(f.state.rpc[1].args.p_user,user);assert.equal(f.state.rpc[1].args.p_event,'group-bid');
 assert.deepEqual(f.state.calls.map(x=>x.url),['https://api.line.me/v2/bot/message/reply']);
 const anonymous=fixture();await anonymous.webhook([{...base,source:{type:'group',groupId:group}}]);assert.deepEqual(anonymous.state.rpc.map(x=>x.name),['record_line_group_event']);
});

test('A group is bound only when the named staff member is really in it',async()=>{
 const group='C'+'d'.repeat(32),candidate={staff_id:'staff-a',line_user_id:'U'+'a'.repeat(32)},join={timestamp:Date.now(),type:'join',source:{type:'group',groupId:group}};
 const f=fixture({groupNeeds:{group:true,bind:false},line:{candidate}});await f.webhook([join]);
 assert.equal(JSON.stringify(f.state.rpc.find(x=>x.name==='bind_line_group').args),JSON.stringify({p_group:group,p_staff:'staff-a'}));
 const absent=fixture({groupNeeds:{group:true},line:{candidate,member:false}});await absent.webhook([join]);assert(!absent.state.rpc.some(x=>x.name==='bind_line_group'));
 const later=fixture({line:{candidate}});await later.webhook([{timestamp:Date.now(),type:'memberJoined',source:{type:'group',groupId:group}}]);assert(later.state.rpc.some(x=>x.name==='bind_line_group'));
 const denied=fixture({line:{groups:[group]}});assert.equal((await denied.request('sync-line-groups')).status,401);assert.equal(denied.state.calls.length,0);
 const sync=fixture({line:{groups:[group],candidate,used:12}});const result=await (await sync.request('sync-line-groups',{'x-delivery-dispatch':'private-dispatch'})).json();
 assert.deepEqual(result,{groups:1,failed:0,quota:{limit:200,used:12}});assert(!sync.state.calls.some(x=>x.url.endsWith('/push')||x.url.endsWith('/reply')));
});

test('Shipping goes to exactly one place: the staff group, or the staff member when the group is unsafe or refused',async()=>{
 const group='C'+'2'.repeat(32),user='U'+'1'.repeat(32),retryKey='c8b8391d-b7b2-4de8-a62e-e910410bf7b9';
 const payload={itemId:'afc5bc0f-677e-4c03-b8ff-5aa806ef129b',serial:'2392',sku:'2392-EEMM-20261002-591',supplierUrl:null,images:['front','model','code'].map(x=>'https://fixture.invalid/'+x+'.jpg'),lineRetryKey:retryKey};
 const rows=[{id:'e7ec5622-fef2-4d58-a7a9-9b53e10c2799',lease:'fixture-lease',eligible:true,recipient:user,payload}];
 const send=async options=>{const f=fixture({rows,...options});await f.request('dispatch',{'x-delivery-dispatch':'private-dispatch'});return{f,pushes:f.state.calls.filter(x=>x.url.endsWith('/push')).map(x=>({to:JSON.parse(x.init.body).to,key:x.init.headers['X-Line-Retry-Key']})),state:f.state.rpc.findLast(x=>x.name==='finish_delivery_line').args.p_state};};
 let r=await send({destination:{group}});assert.deepEqual(r.pushes,[{to:group,key:retryKey}]);assert.equal(r.state,'sent');
 r=await send({});assert.deepEqual(r.pushes,[{to:user,key:retryKey}]);
 r=await send({destination:{group},line:{member:false}});assert.deepEqual(r.pushes,[{to:user,key:retryKey}]);
 // 2026-12-29：残りの通数では個別に切り替えない。数を入れて戻したときだけ切り替わる。
 for(const line of [{used:159,count:2},{used:200},{quotaFail:true}]){r=await send({destination:{group},line});assert.deepEqual(r.pushes,[{to:group,key:retryKey}],JSON.stringify(line));}
 for(const line of [{member:false},{used:159,count:2},{quotaFail:true},{count:0}]){r=await send({reserve:40,destination:{group},line});assert.deepEqual(r.pushes,[{to:user,key:retryKey}],JSON.stringify(line));}
 r=await send({reserve:40,destination:{group},line:{used:158,count:2}});assert.deepEqual(r.pushes,[{to:group,key:retryKey}]);
 r=await send({destination:{group,sentTo:group},line:{member:false}});assert.deepEqual(r.pushes,[{to:group,key:retryKey}],'a retry never moves to another place');
 r=await send({destination:{group,sentTo:user}});assert.deepEqual(r.pushes,[{to:user,key:retryKey}]);
 for(const groupStatus of [429,503]){r=await send({destination:{group},line:{groupStatus}});assert.equal(r.pushes.length,1);assert.equal(r.state,'pending');}
 r=await send({destination:{group},pushStatus:0});assert.equal(r.pushes.length,1);assert.equal(r.state,'pending');
 r=await send({destination:{group},line:{groupStatus:403}});assert.deepEqual(r.pushes,[{to:group,key:retryKey},{to:user,key:'11111111-2222-4333-8444-555555555555'}]);assert.equal(r.state,'sent');
 const notice=fixture({destination:{group},line:{notices:[{id:'n',lease:'l',retry_key:retryKey,body:'作業が止まっている品物'}]}});await notice.request('dispatch-staff-notices',{'x-delivery-dispatch':'private-dispatch'});
 assert.deepEqual(notice.state.calls.filter(x=>x.url.endsWith('/push')).map(x=>JSON.parse(x.init.body).to),[group]);
});

test('A group save failure asks LINE to resend but never blocks one-to-one events in the same delivery',async()=>{
 const f=fixture({groupFail:true}),at=Date.now();
 const direct={webhookEventId:'bid-event',timestamp:at,type:'message',replyToken:'fixture-reply',source:{type:'user',userId:'U'+'c'.repeat(32)},message:{id:'6001',type:'text',text:'入札開始'}};
 const result=await f.webhook([{...direct,source:{type:'group',groupId:'C'+'d'.repeat(32)},message:{id:'6000',type:'text',text:'こんにちは'}},direct]);
 assert.equal(result.status,500);assert(f.state.rpc.some(x=>x.name==='record_staff_bid_report'));assert.equal(f.state.calls.filter(x=>x.url.endsWith('/reply')).length,1);
});
