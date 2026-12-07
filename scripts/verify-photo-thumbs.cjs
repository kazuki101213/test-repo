// Lists show small photo versions; older photos get theirs made once from the shown image.
const fs=require('fs'),vm=require('vm'),ts=require('typescript'),assert=require('assert/strict');
const compile=file=>ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
(async()=>{
 const calls={uploads:[],rpc:[]};let uploadError=null;
 const supabase={storage:{from:bucket=>({upload:async(path,blob,options)=>{calls.uploads.push({bucket,path,type:blob.type,upsert:options.upsert});return{error:uploadError};}})},
  rpc:async(name,args)=>{calls.rpc.push([name,args]);return{error:null};}};
 const drawn=[];
 const document={createElement:()=>{const canvas={width:0,height:0,getContext:()=>({fillRect(){},drawImage:(_s,_x,_y,w,h)=>drawn.push([w,h]),set fillStyle(v){}}),
  toBlob:(done,type)=>done(new Blob(['small'],{type}))};return canvas;}};
 const ctx={exports:{},require:name=>{if(name==='./supabase')return{getSupabase:()=>supabase};throw Error(name);},document,Blob,Promise,Math,Set,String,Error};
 vm.runInNewContext(compile('packages/shared/src/photoThumbs.ts'),ctx);
 const t=ctx.exports;
 assert.equal(t.photoThumbPath('A123/u.jpg'),'A123/thumbs/u.jpg');
 assert.equal(t.photoThumbPath('A123/reflected-x.jpg'),'A123/thumbs/reflected-x.jpg');
 assert.equal(t.photoThumbPath('nofolder.jpg'),null,'Same rule as the database check');
 // The database uses the same rule.
 assert(fs.readFileSync('supabase/migrations/20261207170000_item_photo_thumbnails.sql','utf8').includes("regexp_replace(p_storage_path, '/([^/]+)$', '/thumbs/\\1')"));
 const image={naturalWidth:1600,naturalHeight:1200};
 await t.addMissingPhotoThumb({id:'p1',thumbPath:'A/thumbs/1.jpg'},image);
 assert.deepEqual(drawn.at(-1),[400,300],'Long edge becomes 400px from the real image size');
 assert.deepEqual(JSON.parse(JSON.stringify(calls.uploads)),[{bucket:'item-photos',path:'A/thumbs/1.jpg',type:'image/jpeg',upsert:false}]);
 assert.deepEqual(JSON.parse(JSON.stringify(calls.rpc)),[['register_item_photo_thumb',{p_photo_id:'p1'}]]);
 await t.addMissingPhotoThumb({id:'p1',thumbPath:'A/thumbs/1.jpg'},image);
 assert.equal(calls.uploads.length,1,'Each photo is tried once per page load');
 await t.addMissingPhotoThumb({id:'p2'},image);
 assert.equal(calls.uploads.length,1,'Photos that already have a small version are left alone');
 await t.addMissingPhotoThumb({id:'p3',thumbPath:'A/thumbs/3.jpg'},{naturalWidth:0,naturalHeight:0});
 assert.equal(calls.uploads.length,1,'An image that did not load is not used');
 uploadError={message:'The resource already exists',statusCode:'409'};
 await t.addMissingPhotoThumb({id:'p4',thumbPath:'A/thumbs/4.jpg'},image);
 assert.equal(calls.rpc.length,2,'A small version someone else already made is registered');
 uploadError={message:'new row violates row-level security policy',statusCode:'403'};
 await t.addMissingPhotoThumb({id:'p5',thumbPath:'A/thumbs/5.jpg'},image);
 assert.equal(calls.rpc.length,2,'Not allowed: nothing is registered and nothing breaks');
 // Display URLs of small versions are reused like full ones, so the browser cache works for lists.
 const cache={exports:{},localStorage:undefined,Map,JSON,Array,Date};
 vm.runInNewContext(compile('packages/shared/src/photoUrlCache.ts'),cache);
 const first=cache.exports.stablePhotoUrls('u',[{id:'p',url:'https://s/x.jpg?token=1',thumbUrl:'https://s/thumbs/x.jpg?token=1'}],1000);
 const again=cache.exports.stablePhotoUrls('u',[{id:'p',url:'https://s/x.jpg?token=2',thumbUrl:'https://s/thumbs/x.jpg?token=2'}],2000);
 assert.equal(again[0].thumbUrl,first[0].thumbUrl);assert.equal(again[0].url,first[0].url);
 // Lists use the small version and fall back to the full photo.
 for(const file of['apps/delivery/src/components/PhotoImg.tsx','apps/admin/src/components/InventoryPhotos.tsx']){
  const source=fs.readFileSync(file,'utf8');
  assert.match(source,/thumbUrl\?'thumb':'full'|thumbUrl \? 'thumb' : 'full'/,file);
  assert.match(source,/addMissingPhotoThumb/,file);assert.match(source,/crossOrigin=/,file);
 }
 for(const file of['apps/delivery/src/pages/TaskDetail.tsx','apps/delivery/src/components/SellerPanel.tsx','apps/delivery/src/components/LineShippingSettings.tsx'])
  assert.match(fs.readFileSync(file,'utf8'),/<PhotoImg photo=\{photo\}/,file);
 // New uploads store their small version with the photo.
 const api=fs.readFileSync('apps/delivery/src/api.ts','utf8');
 assert.match(api,/thumbPath \? \{ thumb_path: thumbPath \} : \{\}/);assert.match(api,/remove\(thumbPath \? \[path, thumbPath\] : \[path\]\)/);
 console.log('PASS: small photo versions are made once, registered, reused and shown with full-photo fallback');
})().catch(error=>{console.error(error);process.exitCode=1;});
