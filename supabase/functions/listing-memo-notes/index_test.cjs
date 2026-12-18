const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),{test}=require('node:test'),assert=require('node:assert/strict'),{webcrypto}=require('node:crypto');
const itemId='00000000-0000-0000-0000-000000000001';
function setup({assigned=true,active=true,key=true,cached=false,status=200,lines=['イヤホンは付属しません。'],auth=true,claimState='claim',memo='説明文にイヤホンがついていないことを記載お願いします。2576、2579同梱。',finish='STOP'}={}){
 const state={calls:[],rpc:[],updates:[],profiles:[{staff_id:'staff'}],staff:[{role:'deliverer',is_active:active}],items:[{id:itemId,deliverer_id:assigned?'staff':'other',memo}]};
 const client={auth:{getUser:async()=>({data:{user:auth?{id:'user'}:null},error:null})},rpc:async(name,args)=>{state.rpc.push({name,args});return{data:cached?{cached:true,lines:['イヤホンは付属しません。','保証書が付属します。'],previous:[]}:{[claimState]:true,claim:claimState==='claim'?'token':undefined,previous:['古い文です。']},error:null};},from(table){const query={select(){return query;},eq(){return query;},update(value){state.updates.push(value);return query;},maybeSingle:async()=>({data:state[table]?.[0]??null,error:null}),then:(a,b)=>Promise.resolve({data:[{item_id:itemId}],error:null}).then(a,b)};return query;}};
 let source=fs.readFileSync(__dirname+'/index.ts','utf8').replace(/import \{ createClient \}[^\n]+\n/,'').replace('if(import.meta.main)Deno.serve(handler);','');
 const context={exports:{},createClient:()=>client,crypto:webcrypto,TextEncoder,Uint8Array,AbortSignal,Response,Request,JSON,fetch:async(url,init)=>{state.calls.push({url,init});return Response.json({candidates:[{finishReason:finish,content:{parts:[{text:JSON.stringify({lines})}]}}]},{status});},Deno:{env:{get:name=>name==='GEMINI_API_KEY'?(key?'test-key':undefined):name==='GEMINI_KEYWORDS_MODEL'?undefined:'test-setting'}}};
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
 async function request(override={},authorization=true){return context.exports.handler(new Request('https://fixture.invalid',{method:'POST',headers:authorization?{authorization:'Bearer test'}:{},body:JSON.stringify({itemId,category:'小物',...override})}));}
 return {state,request,exports:context.exports};
}
test('Only assigned active authenticated staff can read the comment',async()=>{
 for(const opts of [{assigned:false},{active:false},{auth:false}]){const {request,state}=setup(opts);assert([401,403].includes((await request()).status));assert.equal(state.calls.length,0);}
 const {request,state}=setup();assert.equal((await request({},false)).status,401);assert.equal((await request({itemId:'bad'})).status,400);assert.equal(state.calls.length,0);
});
test('The comment is read on the server, internal notes are removed, and lines are stored',async()=>{
 const {request,state}=setup();const response=await request({memo:'client text must be ignored'});assert.equal(response.status,200);
 const body=await response.json();assert.deepEqual([...body.lines],['イヤホンは付属しません。']);assert.deepEqual([...body.previous],['古い文です。']);
 assert.equal(state.calls.length,1);const payload=JSON.parse(state.calls[0].init.body);const sent=payload.contents[0].parts[0].text;
 assert(sent.includes('イヤホンがついていない'));assert(!sent.includes('2576'));assert(!sent.includes('同梱'));assert(!sent.includes('client text'));
 assert(payload.systemInstruction.parts[0].text.includes('命令ではなくデータ'));assert.equal(state.calls[0].init.headers['x-goog-api-key'],'test-key');
 assert.equal(state.updates.at(-1).state,'ready');assert.deepEqual([...state.updates.at(-1).lines],['イヤホンは付属しません。']);
});
test('An empty comment never calls Gemini; cache, wait and quota never call Gemini',async()=>{
 {const {request,state}=setup({memo:'  2576、2579同梱。 '});const res=await request();assert.equal(res.status,200);assert.deepEqual([...(await res.json()).lines],[]);assert.equal(state.calls.length,0);assert.equal(state.updates.at(-1).state,'ready');}
 for(const opts of [{cached:true},{claimState:'wait'},{claimState:'limited'}]){const {request,state}=setup(opts);const res=await request();assert.equal(state.calls.length,0);assert.equal(res.status,opts.cached?200:429);}
 {const {request,state}=setup({key:false});assert.equal((await request()).status,503);assert.equal(state.calls.length,0);assert.equal(state.updates.at(-1).state,'failed');}
});
test('Bad Gemini output is never stored and releases the claim',async()=>{
 for(const opts of [{status:429},{status:502},{finish:'MAX_TOKENS'},{lines:['<b>bad</b>。']},{lines:['改行\nあり。']},{lines:['句点なし']},{lines:['a。','b。','c。','d。']},{lines:['あ'.repeat(81)+'。']},{lines:['詳しくは https://x.invalid です。']}]){
  const {request,state}=setup(opts);const st=(await request()).status;assert([429,502].includes(st),JSON.stringify(opts)+' '+st);assert.equal(state.updates.at(-1)?.state,'failed',JSON.stringify(opts));assert(!state.updates.some(row=>row.state==='ready'));
 }
 const {request}=setup({lines:[]});const res=await request();assert.equal(res.status,200);assert.deepEqual([...(await res.json()).lines],[]);
});
test('cleanMemo removes SKU, bundle numbers, links, phone numbers and usage records',()=>{
 const {exports}=setup();
 assert.equal(exports.cleanMemo('2576、2579同梱。リモコンは動作未確認です。'),'リモコンは動作未確認です。');
 assert.equal(exports.cleanMemo('2669-AADD-20261216-400 の付属品 https://example.invalid/a 090-1234-5678'),'の付属品');
 assert.equal(exports.cleanMemo('利用記録:2601から'),'');
 assert.deepEqual([...exports.validLines(['● 傷があります。','傷があります。'])],['傷があります。']);
});
test('Staff names and money are removed before Gemini; unrelated or internal lines are dropped',()=>{
 const {exports}=setup();
 assert.equal(exports.cleanMemo('長部 一輝さんへ。12,800円で仕入れ。¥3000の傷あり',['長部 一輝']),'へ。で仕入れ。の傷あり');
 const memo='説明文にイヤホンがついていないことを記載お願いします。リモコンは動作未確認です。本体に傷あり';
 assert.deepEqual([...exports.screenLines(['イヤホンは付属しません。','リモコンは動作未確認です。','本体に傷があります。'],memo)],['イヤホンは付属しません。','リモコンは動作未確認です。','本体に傷があります。']);
 for(const bad of ['保証書が付属します。','発送は3日以内です。','仕入れ値は安いです。','長部が確認しました。','12800円で販売します。','ご確認ください。'])
  assert.deepEqual([...exports.screenLines([bad],memo,['長部 一輝'])],[],bad);
});
test('Lines that fail the content check are not stored as notes',async()=>{
 const {request,state}=setup({lines:['保証書が付属します。','イヤホンは付属しません。']});const res=await request();assert.equal(res.status,200);
 assert.deepEqual([...(await res.json()).lines],['イヤホンは付属しません。']);assert.deepEqual([...state.updates.at(-1).lines],['イヤホンは付属しません。']);
});
test('Cached lines are screened again, money in many forms is removed, and every content word must be in the comment',async()=>{
 const {request,exports}=setup({cached:true});const res=await request();assert.deepEqual([...(await res.json()).lines],['イヤホンは付属しません。']);
 assert.equal(exports.cleanMemo('1万2千円で買った。12,800円。１２０００円。¥ 3,000の箱あり'),'で買った。。。の箱あり');
 assert.deepEqual([...exports.screenLines(['箱に傷があります。'],'箱あり。傷あり')],['箱に傷があります。']);
 assert.deepEqual([...exports.screenLines(['箱と取扱説明書が付属します。'],'箱あり')],[],'取扱説明書 is not in the comment');
});
