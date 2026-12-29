const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),{test}=require('node:test'),assert=require('node:assert/strict');
const context={exports:{},URL,Response,AbortSignal,Uint8Array,Error,btoa,fetch,console:{error(){}}};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(__dirname+'/read.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
const {readLineImages,readImageText,imageMime}=context.exports;
const jpeg=new Uint8Array([255,216,255,0,1,2]);
const answer=(output,finishReason='STOP')=>({candidates:[{finishReason,content:{parts:[{text:JSON.stringify(output)}]}}]});
function fixture({ids=['1'],content=()=>new Response(jpeg),ai=()=>Response.json(answer({summary:'設定画面のスクリーンショット。',text:'本体のみ'}))}={}){
 const saved=[],calls=[];
 const admin={rpc:async(name,args)=>{if(name==='claim_line_images')return{data:ids.map(message_id=>({message_id})),error:null};saved.push({...args});return{data:true,error:null};}};
 const fetcher=async(url,init)=>{calls.push({url,init});return url.startsWith('https://api-data.line.me/')?content(url):ai();};
 return{saved,calls,run:(more={})=>readLineImages({admin,token:'line-token',apiKey:'ai-key',fetcher,...more})};
}
test('a photo becomes text beside its message and the file is not kept',async()=>{
 const f=fixture();assert.deepEqual({...await f.run()},{claimed:1,read:1});
 assert.deepEqual(f.saved,[{p_message:'1',p_text:'設定画面のスクリーンショット。\n［写真の中の文字］\n本体のみ'}]);
 assert.equal(f.calls[0].url,'https://api-data.line.me/v2/bot/message/1/content');
 assert(!f.calls[1].url.includes('ai-key'));assert(!f.calls[1].init.body.includes('line-token'));
});
test('one failed photo is left for a retry and does not stop the others',async()=>{
 const f=fixture({ids:['1','2','3'],content:url=>url.includes('/1/')?new Response('',{status:500}):url.includes('/3/')?new Response('',{status:404}):new Response(jpeg)});
 assert.deepEqual({...await f.run()},{claimed:3,read:1});assert.deepEqual(f.saved.map(row=>row.p_message).sort(),['2','3']);
 const early=fixture({content:()=>new Response('',{status:202})});assert.equal((await early.run()).read,0);assert.equal(early.saved.length,0);
 const down=fixture({ai:()=>new Response('',{status:429})});assert.equal((await down.run()).read,0);assert.equal(down.saved.length,0);
});
test('missing settings never contact LINE or claim a photo',async()=>{const f=fixture();assert.equal((await f.run({apiKey:undefined})).claimed,0);assert.equal((await f.run({model:'../evil'})).claimed,0);assert.equal(f.calls.length,0);});
test('formats, incomplete answers and card numbers',()=>{
 assert.equal(imageMime(jpeg),'image/jpeg');assert.equal(imageMime(new Uint8Array([1,2,3])),null);
 assert.throws(()=>readImageText(answer({summary:'a',text:''},'MAX_TOKENS')));assert.throws(()=>readImageText(answer({summary:'',text:'a'})));
 const text=readImageText(answer({summary:'画面。',text:'4111 1111 1111 1111 追跡番号 123456789012 注文番号 249-1234567-1234567'}));
 assert(!text.includes('4111'));assert(text.includes('123456789012'));assert(text.includes('249-1234567-1234567'));
});
