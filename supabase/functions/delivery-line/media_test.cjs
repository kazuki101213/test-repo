const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),{test}=require('node:test'),assert=require('node:assert/strict');
function load(file){const context={exports:{},Uint8Array,atob,AbortSignal,fetch,URL,Response,console};vm.runInNewContext(ts.transpileModule(fs.readFileSync(__dirname+'/'+file,'utf8').replace(/^import .*\n/gm,''),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);return context.exports;}
const {prepareShippingMedia}=load('media.ts'),{shippingMessages}=load('validation.ts');
const png='data:image/png;base64,iVBORw0KGgo=';
const media={itemId:'afc5bc0f-677e-4c03-b8ff-5aa806ef129b',serial:'2392',sku:'2392-EEMM-20261002-591',supplierUrl:'https://auctions.yahoo.co.jp/jp/auction/c1236938625',photoPaths:['front.jpg','model.jpg'],codeOperationId:'current-code'};
test('Mercari delivery details and configured drop-off reach the LINE text',async()=>{
 const shipping={method:'らくらくメルカリ便',size:'宅急便180〜200',dropoff:'ヤマト営業所'};
 const payload=await prepareShippingMedia({...fixture(),media:{...media,automatic:true,shipping},deliveryId:'delivery'});
 const [message,...images]=shippingMessages(payload);
 assert.match(message.text,/配送方法：らくらくメルカリ便\n配送サイズ：宅急便180〜200\n発送場所：ヤマト営業所/);
 assert.equal(images.length,3);
});
function fixture({code=png,failHead=false}={}){const actions=[];const query={select(){return query;},eq(k,v){actions.push([k,v]);return query;},maybeSingle:async()=>({data:{result:{qr_code:code}}})};const admin={from(t){actions.push(['table',t]);return query;},storage:{from(bucket){return{upload:async(path,bytes)=>{actions.push(['upload',bucket,path,bytes.length]);return{};},createSignedUrls:async(paths,ttl)=>{actions.push(['photos',bucket,ttl]);return{data:paths.map(p=>({signedUrl:'https://fixture.invalid/'+p}))};},createSignedUrl:async(path,ttl)=>{actions.push(['code',bucket,ttl]);return{data:{signedUrl:'https://fixture.invalid/'+path}};}};}}};return{actions,admin,QRCode:{toDataURL:async()=>{actions.push(['generate']);return png;}},fetcher:async(url,opts)=>{actions.push(['fetch',opts.method]);return new Response(null,{status:failHead?404:200,headers:{'content-type':'image/jpeg','content-length':'100'}});}};}
test('Current code is reused, only code image uploaded, product photos signed without copies',async()=>{const f=fixture(),p=await prepareShippingMedia({...f,media,deliveryId:'delivery'});assert.equal(p.images.length,3);assert.equal(shippingMessages(p).length,4);assert.equal(f.actions.filter(x=>x[0]==='upload').length,1);assert.equal(f.actions.find(x=>x[0]==='upload')[1],'line-shipping-codes');assert(f.actions.some(x=>x[0]==='item_id'&&x[1]===media.itemId));assert.equal(f.actions.filter(x=>x[0]==='fetch'&&x[1]==='HEAD').length,3);assert(!f.actions.some(x=>x[0]==='generate'));});
test('Unset small size sends requested text and two photos, without code lookup/upload',async()=>{const f=fixture(),p=await prepareShippingMedia({...f,media:{...media,codeOperationId:null,withoutBarcode:'size_unset'},deliveryId:'delivery'});assert.equal(p.withoutBarcode,'size_unset');assert.equal(shippingMessages(p).length,3);assert(!f.actions.some(x=>['upload','table','generate'].includes(x[0])));assert.equal(p.images.length,2);});
test('Missing/invalid code or failed image never degrades to size-unset exception',async()=>{for(const opts of[{code:''},{code:'data:text/html;base64,AAAA'},{failHead:true}]){await assert.rejects(prepareShippingMedia({...fixture(opts),media,deliveryId:'delivery'}));}await assert.rejects(prepareShippingMedia({...fixture(),media:{...media,codeOperationId:null},deliveryId:'delivery'}));assert.throws(()=>shippingMessages({...media,images:['https://fixture.invalid/front.jpg','https://fixture.invalid/model.jpg']}));});
test('QR content becomes one PNG and signed URLs remain fixed for API retry payload',async()=>{const f=fixture({code:'fixture-qr-content'}),p=await prepareShippingMedia({...f,media,deliveryId:'delivery'});assert.equal(f.actions.filter(x=>x[0]==='generate').length,1);assert(f.actions.some(x=>x[0]==='code'&&x[2]===604800));assert.equal(p.images[2],'https://fixture.invalid/delivery.png');});

test('Automatic notifications require both photos and do not render a missing code as size unset',async()=>{
 for(const photoPaths of [[],['front.jpg']]){
  await assert.rejects(prepareShippingMedia({...fixture(),media:{...media,automatic:true,photoPaths},deliveryId:'automatic'}));
 }
 await assert.rejects(prepareShippingMedia({...fixture(),media:{...media,automatic:true,codeOperationId:null},deliveryId:'automatic'}));
 for(const withoutBarcode of ['size_unset','carrier_instructions']){
  const f=fixture(),payload=await prepareShippingMedia({...f,media:{...media,automatic:true,codeOperationId:null,withoutBarcode},deliveryId:'automatic'});
  assert.equal(payload.images.length,2);
  assert.equal(payload.withoutBarcode,withoutBarcode);
  assert.equal(shippingMessages(payload).length,3);
  assert(!f.actions.some(x=>x[0]==='upload'));
 }
});

test('Bundled trade: one LINE request lists both items, three photos and one code (2026-12-10)',async()=>{
 const bundle=[{itemId:'ff331cb2-b2ec-446b-95b9-4b137645f65d',serial:'2530',sku:'2530-AALL-20261124-2861'}];
 const f=fixture(),payload=await prepareShippingMedia({...f,media:{...media,automatic:true,bundle,photoPaths:['front.jpg','other-front.jpg','model.jpg']},deliveryId:'bundle'});
 const [message,...images]=shippingMessages(payload);
 assert.equal(images.length,4);
 assert.match(message.text,/^発送お願いします。\n2点を同じ箱で発送してください（まとめて取引・配送コードは1つ）。\n【2392】\n2392-EEMM-20261002-591\n【2530】（同じ箱）\n2530-AALL-20261124-2861\n/);
 assert.equal(f.actions.filter(x=>x[0]==='upload').length,1);
 // 写真の枚数が合わない・同じ箱が2点以上（LINEの5通を超える）・形の違う相手は送らない。
 await assert.rejects(prepareShippingMedia({...fixture(),media:{...media,automatic:true,bundle},deliveryId:'bundle'}));
 await assert.rejects(prepareShippingMedia({...fixture(),media:{...media,automatic:true,bundle:[...bundle,...bundle],photoPaths:['a.jpg','b.jpg','c.jpg','d.jpg']},deliveryId:'bundle'}));
 await assert.rejects(prepareShippingMedia({...fixture(),media:{...media,automatic:true,bundle:[{itemId:'x',serial:'2530',sku:'s'}],photoPaths:['a.jpg','b.jpg','c.jpg']},deliveryId:'bundle'}));
 assert.throws(()=>shippingMessages({...payload,images:payload.images.slice(0,3)}));
 // 同じ箱が無いときは今までどおり。
 const single=shippingMessages(await prepareShippingMedia({...fixture(),media:{...media,automatic:true},deliveryId:'single'}));
 assert.match(single[0].text,/^発送お願いします。\n【2392】/);
 assert(!single[0].text.includes('同じ箱'));
});
