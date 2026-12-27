// 2026-12-27：午前1時は「追跡」「受け取り」「5分ごと」のアラームが同時に動く。
// 購入履歴の仕事を保存した直後に別のアラームが割り込んでも、一覧だけの古い読み取りを始めないことを確かめる。
import test from 'node:test';
import assert from 'node:assert/strict';
import {settingsDefault} from '../../tools/fleamarket-extension/core.js';
const realTimeout=globalThis.setTimeout;
globalThis.setTimeout=(callback,delay,...args)=>realTimeout(callback,new Error().stack?.includes('/navigation-pacing.js:')?0:delay,...args);
const LIST='https://paypayfleamarket.yahoo.co.jp/my/purchase';
const data={},requests=[],saved=[];let listener,alarmHandler,interrupt=null;
globalThis.chrome={
 storage:{local:{get:async keys=>typeof keys==='string'?{[keys]:structuredClone(data[keys])}:Object.fromEntries(keys.map(k=>[k,structuredClone(data[k])])),
  set:async obj=>{Object.assign(data,structuredClone(obj));if(obj.job){saved.push(structuredClone(obj.job));if(interrupt){const run=interrupt;interrupt=null;await run();}}},remove:async key=>{delete data[key];},setAccessLevel:async()=>{}}},
 runtime:{id:'unit',getManifest:()=>({version:'0.1.2'}),getURL:path=>'chrome-extension://unit/'+path,onMessage:{addListener:fn=>listener=fn},onInstalled:{addListener:()=>{}},onStartup:{addListener:()=>{}}},
 alarms:{get:async()=>null,create:async()=>{},clear:async()=>{},onAlarm:{addListener:fn=>alarmHandler=fn}},action:{setBadgeText:async()=>{}},
 tabs:{query:async()=>[],create:async({url})=>({id:1,url}),update:async()=>{},get:async()=>({id:1,status:'complete',url:LIST}),remove:async()=>{},sendMessage:async(id,m)=>{
  if(m.type==='fm:identity')return {ok:true,value:{confirmed:true}};
  if(m.type==='fm:list')return {ok:true,value:{links:[],nextUrl:null,purchaseRows:[],emptyConfirmed:true,purchases:[{marketplace_item_id:'z756203440',marketplace_url:'https://paypayfleamarket-sec.yahoo.co.jp/item/z756203440/trade/buyer',title:'ファクス 2026年12月26日 19:05 出品者の発送待ち',purchased_at:null,cost_amount:null}]}};
  return {ok:true,value:{}};}},scripting:{executeScript:async()=>[{result:null}]}
};
globalThis.fetch=async(url,options)=>{
 if(!String(url).includes('/rpc/'))return {ok:false,json:async()=>null};
 const name=url.split('/').at(-1);requests.push(name);
 const result=['is_admin','marketplace_purchase_lease'].includes(name)?true:name==='marketplace_purchase_context'?{day:'2026-12-27',cutoff:'2026-12-13',knownIds:[],inventoryIds:[]}:name==='extension_sync_purchase_drafts'?{inserted:1}:[];
 return {ok:true,json:async()=>result};
};
await import('../../tools/fleamarket-extension/background.js');
await new Promise(r=>setTimeout(r,50));
const ui=(type,extra={})=>new Promise(resolve=>listener({type,...extra},{id:'unit',url:'chrome-extension://unit/popup.html'},resolve));
function reset(){
 requests.length=0;saved.length=0;Object.assign(data,{events:[],job:null,outbox:[],lastRun:{},session:{access_token:'mock',refresh_token:'mock',expires_at:Date.now()/1000+3600}});
 const settings=settingsDefault();Object.assign(settings,{openNewTabs:true,mode:'tracking',purchaseImportEnabled:true,migrationConfirmed:true,trackingPolicy:'inventory-first'});
 settings.accounts.forEach(a=>a.enabled=a.id==='flea-2');Object.assign(settings.accounts.find(a=>a.id==='flea-2'),{listUrl:LIST,identity:{selector:'#me',text:'購入者B'}});data.settings=settings;
}
async function drain(){for(let i=0;i<40&&data.job;i++){alarmHandler({name:'fm:work'});await new Promise(r=>setTimeout(r,100));}}

test('仕事を保存した瞬間に別のアラームが動いても、一覧だけの行を仕入れリストへ送らない',async()=>{
 reset();interrupt=async()=>{alarmHandler({name:'fm:work'});await new Promise(r=>setTimeout(r,1500));};
 assert.equal((await ui('start',{kind:'purchases'})).ok,true);await drain();
 assert.equal(requests.includes('extension_sync_purchase_drafts'),false);
 assert.ok(requests.includes('marketplace_purchase_context'));
});
test('購入履歴と追跡の仕事は、最初の保存から読み取り方が決まっている',async()=>{
 for(const [kind,strategy,stage] of [['purchases','purchase-import','purchase-context'],['tracking','inventory-first','inventory']]){
  reset();assert.equal((await ui('start',{kind})).ok,true);assert.equal(saved[0].strategy,strategy);assert.equal(saved[0].stage,stage);
  if(kind==='tracking')assert.equal(data.trackingAccess.runId,saved[0].id);await ui('stop');
 }
});
test('読み取り方の無い購入履歴の仕事が残っていても、取引画面を読む手順からやり直す',async()=>{
 await new Promise(r=>setTimeout(r,2000)); // 前のテストの処理が止まってから始める
 reset();const a=data.settings.accounts.find(a=>a.id==='flea-2');
 data.job={id:'old',kind:'purchases',day:'2026-12-27',accountIndex:0,stage:'list',pageUrl:LIST,seenPages:[],urls:[],index:0,tabId:null,counts:{checked:0,updated:0,rated:0,imported:0,skipped:0,errors:0},settings:data.settings,accounts:[a]};
 alarmHandler({name:'fm:work'});await new Promise(r=>setTimeout(r,1500));await drain();
 assert.equal(requests.includes('extension_sync_purchase_drafts'),false);assert.ok(requests.includes('marketplace_purchase_context'));
});
