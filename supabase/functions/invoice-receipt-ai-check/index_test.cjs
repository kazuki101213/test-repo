// 2026-12-03 領収書の自動照合（Gemini）の決まりと、管理者だけ・同じ写真は読み直さない・失敗は開放することを確かめる。
const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),{test}=require('node:test'),assert=require('node:assert/strict'),{webcrypto}=require('node:crypto');
const staffId='00000000-0000-0000-0000-000000000009';
const receipt={id:'r1',storage_path:'s/2026-11/a.jpg',mime_type:'image/jpeg',spent_on:'2026-11-16',description:'2484 BDZ-ZW1500',amount:1960,category:'配送費'};
const goodReading={readable:true,amount:1960,date:'2026-11-16',click_post:false,cod:'explicit',carrier:'japan_post',summary:'着払いゆうパック100サイズ'};
function load({role='admin',key=true,claim={claim:'token'},reading=goodReading,status=200,rows=[receipt],stored=true}={}){
 const state={calls:[],rpc:[],updates:[]};
 const tables={profiles:[{staff_id:'me'}],staff:[{role,is_active:true}]};
 const client={auth:{getUser:async()=>({data:{user:{id:'user'}},error:null})},
  rpc:async(name,args)=>{state.rpc.push({name,args});return{data:typeof claim==='function'?claim(args):claim,error:null};},
  storage:{from:()=>({download:async()=>({data:new Blob([new Uint8Array([1,2,3])]),error:null})})},
  from(table){const q={select(){return q;},eq(){return q;},order(){return q;},update(value){state.updates.push({table,value});return q;},limit:async()=>({data:rows,error:null}),maybeSingle:async()=>({data:tables[table]?.[0]??null,error:null}),then:(a,b)=>Promise.resolve({data:stored?[{receipt_id:'r1'}]:[],error:null}).then(a,b)};return q;}};
 const source=fs.readFileSync(__dirname+'/index.ts','utf8').replace(/import \{ createClient \}[^\n]+\n/,'').replace('if(import.meta.main)Deno.serve(handler);','');
 const context={exports:{},createClient:()=>client,crypto:webcrypto,TextEncoder,Uint8Array,AbortSignal,Response,Request,Blob,btoa,setTimeout:(fn)=>setTimeout(fn,0),
  fetch:async(url,init)=>{state.calls.push({url,init});return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(reading)}]}}]},{status});},
  Deno:{env:{get:name=>name==='GEMINI_API_KEY'?(key?'test-key':undefined):name.startsWith('GEMINI_')?undefined:'test-setting'}}};
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
 const request=async(body={staffId,month:'2026-11'},auth=true)=>context.exports.handler(new Request('https://fixture.invalid',{method:'POST',headers:auth?{authorization:'Bearer t'}:{},body:JSON.stringify(body)}));
 return {state,request,exports:context.exports};
}
const {exports:{judgeReceipt,parseReading}}=load();

test('着払いの送料・クリックポスト・金額違い・着払いでない送料の判定',()=>{
 assert.equal(judgeReceipt(receipt,goodReading).status,'ok');
 assert.equal(judgeReceipt(receipt,{...goodReading,cod:'likely',carrier:'yamato'}).status,'ok');
 const clickPost={readable:true,amount:240,date:'',click_post:true,cod:'no',carrier:'japan_post',summary:'クリックポスト利用控'};
 assert.equal(judgeReceipt({...receipt,amount:240,description:'クリックポスト'},clickPost).status,'ok','クリックポストは文字と金額が合えば一致');
 const wrong=judgeReceipt({...receipt,amount:240},clickPost.amount===240?{...clickPost,amount:250}:clickPost);
 assert.equal(wrong.status,'warn');assert.match(wrong.reasons[0],/金額が違います/);
 const prepaid=judgeReceipt({...receipt,amount:440},{...goodReading,amount:440,cod:'no',carrier:'yamato'});
 assert.equal(prepaid.status,'warn');assert.match(prepaid.reasons.join(),/着払いの送料ではありません/);
 assert.equal(judgeReceipt({...receipt,category:'梱包資材費',amount:1848},{...goodReading,amount:1848,cod:'unknown',carrier:'none'}).status,'ok','配送費以外は金額だけ');
 assert.equal(judgeReceipt(receipt,{...goodReading,readable:false,amount:null}).status,'warn');
 const late=judgeReceipt(receipt,{...goodReading,date:'2026-10-01'});assert.equal(late.status,'ok');assert.match(late.notes.join(),/日付が違います/);
});

test('読み取り結果の形を確かめる',()=>{
 assert.deepEqual(JSON.parse(JSON.stringify(parseReading(goodReading))),goodReading);
 for(const bad of [null,{...goodReading,amount:-1},{...goodReading,amount:1.5},{...goodReading,cod:'maybe'},{...goodReading,carrier:'x'},{...goodReading,readable:'yes'}])assert.equal(parseReading(bad),null);
 assert.equal(parseReading({...goodReading,date:'11/16'}).date,'');
 assert.ok(!/[\n<>]/.test(parseReading({...goodReading,summary:'a\n<b>'}).summary));
});

test('管理者だけが使える・入力の確認',async()=>{
 for(const role of ['deliverer','purchaser']){const {request,state}=load({role});assert.equal((await request()).status,403);assert.equal(state.calls.length,0);}
 const {request,state}=load();
 assert.equal((await request(undefined,false)).status,401);
 assert.equal((await request({staffId:'x',month:'2026-11'})).status,400);
 assert.equal((await request({staffId,month:'2026-13'})).status,400);
 assert.equal(state.calls.length,0);
});

test('写真をGeminiに送って読み、結果を保存して判定を返す',async()=>{
 const {request,state}=load();
 const res=await request();assert.equal(res.status,200);
 const body=await res.json();assert.equal(body.results[0].status,'ok');assert.equal(body.results[0].entry.description,'2484 BDZ-ZW1500');
 assert.equal(state.calls.length,1);const payload=JSON.parse(state.calls[0].init.body);
 assert.equal(payload.contents[0].parts[0].inline_data.mime_type,'image/jpeg');assert.equal(payload.contents[0].parts[0].inline_data.data,'AQID');
 assert.ok(!JSON.stringify(payload).includes('2484'),'入力した内容・SKUはGeminiに送らない');
 assert.equal(state.calls[0].init.headers['x-goog-api-key'],'test-key');
 assert.equal(state.updates.at(-1).value.state,'ready');
});

test('読み済みは読み直さない・読み中・上限・キーなしではGeminiを呼ばない',async()=>{
 const cached=load({claim:{cached:true,reading:goodReading}});const r=await (await cached.request()).json();assert.equal(r.results[0].status,'ok');assert.equal(cached.state.calls.length,0);
 const wait=load({claim:{wait:true}});assert.equal((await (await wait.request()).json()).results[0].status,'checking');assert.equal(wait.state.calls.length,0);
 const limited=load({claim:{limited:true}});assert.equal((await (await limited.request()).json()).results[0].status,'error');assert.equal(limited.state.calls.length,0);
 const nokey=load({key:false});assert.equal((await nokey.request()).status,503);assert.equal(nokey.state.calls.length,0);
});

test('Geminiの失敗・おかしな結果は保存せず開放する',async()=>{
 for(const opts of [{status:429},{status:500},{reading:{...goodReading,cod:'maybe'}}]){
  const {request,state}=load(opts);const body=await (await request()).json();
  assert.equal(body.results[0].status,'error');assert.equal(state.updates.at(-1).value.state,'failed');assert.ok(!state.updates.some(u=>u.value.state==='ready'));
 }
 const pdf=load({rows:[{...receipt,mime_type:'text/plain'}]});assert.equal((await (await pdf.request()).json()).results[0].status,'error');assert.equal(pdf.state.calls.length,0);
});

test('100件を超えたら、照合しきれていないことを返す',async()=>{
 const rows=Array.from({length:101},(_,i)=>({...receipt,id:'r'+i,storage_path:'s/'+i+'.jpg'}));
 const {request}=load({rows,claim:{cached:true,reading:goodReading}});const body=await (await request()).json();
 assert.equal(body.truncated,true);assert.equal(body.results.length,100);
 const few=load({claim:{cached:true,reading:goodReading}});assert.equal((await (await few.request()).json()).truncated,false);
});

test('Geminiが一時的に5xxを返したら1回だけ読み直す',async()=>{
 const {request,state}=load({status:503});const body=await (await request()).json();
 assert.equal(state.calls.length,2);assert.equal(body.results[0].status,'error');assert.match(body.results[0].reasons[0],/503/);
 const quota=load({status:429});await quota.request();assert.equal(quota.state.calls.length,1,'429は読み直さない');
});
