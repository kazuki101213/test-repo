const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),{test}=require('node:test'),assert=require('node:assert/strict');
const draftId='00000000-0000-0000-0000-000000000001';
function setup({role='admin',active=true,recorder=true,status=null,key=true,remote='あり',http=200,draftState='draft'}={}){
 const state={calls:[],updates:[]};
 const table=name=>{const q={_name:name,_filters:{},select(){return q;},eq(k,v){q._filters[k]=v;return q;},is(){return q;},update(v){state.updates.push(v);q._update=v;return q;},
  maybeSingle:async()=>({data:name==='profiles'?{staff_id:'s'}:name==='staff'?{role,is_active:active}:{id:draftId,state:draftState,title:'SONY BDZ-ZW550 ブルーレイレコーダー',product_id:null,item_description:null,remote_status:status},error:null}),
  then(resolve){resolve({data:[{id:draftId}],error:null});}};return q;};
 const client={auth:{getUser:async()=>({data:{user:{id:'u'}},error:null})},from:table,rpc:async()=>({data:recorder,error:null})};
 let source=fs.readFileSync(__dirname+'/index.ts','utf8').replace(/import \{ createClient \}[^\n]+\n/,'').replace('if(import.meta.main)Deno.serve(handler);','');
 const context={exports:{},createClient:()=>client,AbortSignal,Response,Request,JSON,Date,
  Deno:{env:{get:k=>k==='GEMINI_API_KEY'?(key?'k':undefined):k==='SUPABASE_URL'?'https://x.invalid':k.startsWith('SUPABASE_')?'v':undefined}},
  fetch:async(url,init)=>{state.calls.push({url,init});return new Response(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({remote,reason:'付属品は、リモコンと電源コード'})}]}}]}),{status:http});}};
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
 const request=(body={draftId,description:'付属品は、リモコンと電源コードです。'})=>context.exports.handler(new Request('https://fixture.invalid',{method:'POST',headers:{authorization:'Bearer t'},body:JSON.stringify(body)}));
 return {state,request,exports:context.exports};
}
test('Only active admins can judge, and only Blu-ray recorder drafts',async()=>{
 for(const opts of [{role:'deliverer'},{active:false},{recorder:false},{draftState:'registered'}]){const {request,state}=setup(opts);assert.notEqual((await request()).status,200);assert.equal(state.calls.length,0);}
 const {request,state}=setup();assert.equal((await request({draftId:'bad'})).status,400);assert.equal(state.calls.length,0);
});
test('Judges from title and description, stores the verdict and the description',async()=>{
 const {request,state}=setup();const res=await request();assert.equal(res.status,200);assert.equal((await res.json()).remote,'あり');
 assert.equal(state.calls.length,1);const body=JSON.parse(state.calls[0].init.body);assert(body.contents[0].parts[0].text.includes('リモコンと電源コード'));
 const u=state.updates.at(-1);assert.equal(u.remote_status,'あり');assert(u.item_description.includes('リモコン'));
});
test('Already judged, missing key, Gemini errors and invalid verdicts do not save',async()=>{
 {const {request,state}=setup({status:'なし'});const r=await request();assert.equal((await r.json()).remote,'なし');assert.equal(state.calls.length,0);}
 for(const opts of [{key:false},{http:429},{http:500},{remote:'たぶんある'}]){const {request,state}=setup(opts);assert.notEqual((await request()).status,200);assert.equal(state.updates.length,0);}
});
test('A verdict whose reason is not in the listing text is saved as unknown',async()=>{
 const {exports}=setup();
 assert.equal(exports.groundVerdict({remote:'あり',reason:'リモコン付属'},'付属品は、リモコンと電源コードです。').remote,'不明');
 assert.equal(exports.groundVerdict({remote:'あり',reason:'付属品は リモコンと電源コード'},'付属品は、リモコンと電源コードです。').remote,'あり');
 assert.equal(exports.groundVerdict({remote:'なし',reason:'本体のみ'},'BDZ-ZW550 本体のみ').remote,'なし');
 assert.equal(exports.groundVerdict({remote:'なし',reason:''},'BDZ-ZW550').remote,'不明');
});
