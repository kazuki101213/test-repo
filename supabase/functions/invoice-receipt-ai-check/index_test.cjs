// 2026-12-03 領収書の自動照合（Gemini）の決まりと、管理者だけ・同じ写真は読み直さない・失敗は開放することを確かめる。
const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),{test}=require('node:test'),assert=require('node:assert/strict'),{webcrypto}=require('node:crypto');
const staffId='00000000-0000-0000-0000-000000000009';
const receipt={id:'r1',billing_month:'2026-11-01',storage_path:'s/2026-11/a.jpg',mime_type:'image/jpeg',spent_on:'2026-11-16',description:'配送費（BDZ-ZW1500、2484）',amount:1960,category:'配送費'};
const goodReading={readable:true,amount:1960,date:'2026-11-16',click_post:false,cod:'explicit',carrier:'japan_post',summary:'着払いゆうパック100サイズ',numbers:[],label_expiry:'',items:[],tax_mode:'unknown'};
function load({role='admin',key=true,claim={claim:'token'},reading=goodReading,status=200,rows=[receipt],stored=true,applied=[],applyError=null,codItems=[],auctionItems=[],auctionHtml='',auctionStatus=200,delivery=null,duplicates=[],duplicateError=null}={}){
 const state={calls:[],rpc:[],updates:[]};
 const tables={profiles:[{staff_id:'me'}],staff:[{role,is_active:true}]};
 const client={auth:{getUser:async()=>({data:{user:{id:'user'}},error:null})},
  rpc:async(name,args)=>{state.rpc.push({name,args});if(name==='apply_shipping_receipt_labels')return{data:applyError?null:applied,error:applyError};if(name==='invoice_delivery_check')return{data:delivery,error:null};if(name==='invoice_duplicate_receipts')return{data:duplicateError?null:duplicates,error:duplicateError};return{data:typeof claim==='function'?claim(args):claim,error:null};},
  storage:{from:()=>({download:async()=>({data:new Blob([new Uint8Array([1,2,3])]),error:null})})},
  from(table){let memo=false;const q={select(){return q;},eq(column,value){if(table==='items')state.itemEq=(state.itemEq??[]).concat([[column,value]]);return q;},in(column,value){state.inQueries=(state.inQueries??[]).concat({table,column,value});return q;},ilike(){memo=true;return q;},order(){return q;},update(value){state.updates.push({table,value});return q;},limit:async()=>({data:rows,error:null}),maybeSingle:async()=>({data:tables[table]?.[0]??null,error:null}),then:(a,b)=>Promise.resolve(table==='items'?{data:memo?codItems:auctionItems,error:null}:{data:stored?[{receipt_id:'r1'}]:[],error:null}).then(a,b)};return q;}};
 const source=fs.readFileSync(__dirname+'/index.ts','utf8').replace(/import \{ createClient \}[^\n]+\n/,'').replace('if(import.meta.main)Deno.serve(handler);','');
 const context={exports:{},createClient:()=>client,crypto:webcrypto,TextEncoder,TextDecoder,Uint8Array,AbortSignal,Response,Request,Blob,btoa,setTimeout:(fn)=>setTimeout(fn,0),
  fetch:async(url,init)=>{if(String(url).startsWith('https://auctions.yahoo.co.jp/')){state.pages=(state.pages??[]).concat(String(url));return new Response(auctionHtml,{status:auctionStatus});}state.calls.push({url,init});return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(reading)}]}}]},{status});},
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
 assert.equal(judgeReceipt({...receipt,amount:240,description:'配送費（リモコン、2510）'},{...clickPost,date:receipt.spent_on}).status,'ok','クリックポストは文字と金額と日付が合えば一致');
 // 2026-12-04 クリックポストは日付・金額・利用控えがあれば一致（名前は見ない）。日付が読めない・違うなら要確認
 const dated={...clickPost,date:'2026-11-19'};
 assert.equal(judgeReceipt({...receipt,amount:240,spent_on:'2026-11-19',description:'リモコン　クリックポスト'},dated).status,'ok','名前は見ない');
 assert.match(judgeReceipt({...receipt,amount:240,spent_on:'2026-11-18',description:'クリックポスト'},dated).reasons.join(),/日付が違います/);
 assert.match(judgeReceipt({...receipt,amount:240,spent_on:'2026-11-19',description:'クリックポスト'},clickPost).reasons.join(),/日付を読めません/);
 // 取引日が空欄（-）の利用控えは、ラベル有効期限の7日前を決済日とみなす
 const expiry={...clickPost,label_expiry:'2026-11-26'};
 const byExpiry=judgeReceipt({...receipt,amount:240,spent_on:'2026-11-19',description:'クリックポスト'},expiry);
 assert.equal(byExpiry.status,'ok');assert.match(byExpiry.notes.join(),/決済日（ラベル有効期限 2026-11-26 の7日前）/);
 // 取引日（差し出した日）と決済日が違っても、入力がどちらかと同じなら一致
 const both={...clickPost,date:'2026-11-29',label_expiry:'2026-12-04'};
 assert.equal(judgeReceipt({...receipt,amount:240,spent_on:'2026-11-27',description:'クリックポスト'},both).status,'ok');
 assert.equal(judgeReceipt({...receipt,amount:240,spent_on:'2026-11-29',description:'クリックポスト'},both).status,'ok');
 assert.match(judgeReceipt({...receipt,amount:240,spent_on:'2026-11-28',description:'クリックポスト'},both).reasons.join(),/取引日 2026-11-29・決済日 2026-11-27/);
 assert.match(judgeReceipt({...receipt,amount:240,spent_on:'2026-11-20',description:'クリックポスト'},expiry).reasons.join(),/日付が違います（写真 決済日 2026-11-19（ラベル有効期限の7日前）/);
 assert.match(judgeReceipt({...receipt,amount:240,spent_on:'2026-11-19',description:'クリックポスト'},{...dated,amount:250}).reasons.join(),/金額が違います/);
 assert.equal(judgeReceipt({...receipt,amount:240,spent_on:'2026-11-19',description:'クリックポスト'},{...dated,carrier:'none',cod:'unknown'}).status,'warn','クリックポストの文字が載っているだけの書類は一致にしない');
 const wrong=judgeReceipt({...receipt,amount:240},clickPost.amount===240?{...clickPost,amount:250}:clickPost);
 assert.equal(wrong.status,'warn');assert.match(wrong.reasons[0],/金額が違います/);
 const prepaid=judgeReceipt({...receipt,amount:440},{...goodReading,amount:440,cod:'no',carrier:'yamato'});
 assert.equal(prepaid.status,'warn');assert.match(prepaid.reasons.join(),/着払いの送料ではありません/);
 assert.equal(judgeReceipt({...receipt,category:'梱包資材費',amount:1848},{...goodReading,amount:1848,cod:'unknown',carrier:'none'}).status,'ok','配送費以外は金額だけ');
 assert.equal(judgeReceipt(receipt,{...goodReading,readable:false,amount:null}).status,'warn');
 const late=judgeReceipt(receipt,{...goodReading,date:'2026-10-01'});assert.equal(late.status,'ok');assert.match(late.notes.join(),/日付が違います/);
});

test('2026-12-04 配送費の名前は「配送費（型番、通番号）」。そろっていないものと二重請求は要確認',()=>{
 const {exports:{shippingSerial,duplicateShipping}}=load();
 assert.equal(shippingSerial('配送費（BDZ-ZW1500、2483）'),'2483');
 assert.equal(shippingSerial('配送費（BD-HDW80、999）'),'999','古い品物の3桁の通番号も形どおり');
 for(const bad of ['2483','配送費（2B-C10BW1）','配送費(2483、BDZ-ZW1500)','配送費（2483、BDZ-ZW1500）','着払い',null])assert.equal(shippingSerial(bad),null,String(bad));
 for(const text of ['2483','配送費（DMR-2W201）','着払い'])assert.match(judgeReceipt({...receipt,description:text},goodReading).reasons.join(),/型番、通番号/);
 assert.equal(judgeReceipt({...receipt,category:'梱包資材費',description:'テープ'},goodReading).status,'ok','配送費以外は名前を見ない');
 const row={id:'n',category:'配送費',description:'配送費（BD-UT2200、2411）'};
 assert.equal(duplicateShipping(row,[{id:'n',billing_month:'2026-11-01',description:row.description}]),null,'自分自身は数えない');
 assert.equal(duplicateShipping(row,[{id:'o',billing_month:'2026-10-01',description:'配送費（BD-UT2200、2411）'},{id:'p',billing_month:'2026-11-01',description:'配送費（X、2412）'}]),'同じ通番号（2411）の配送費が別の領収書（2026年10月分）にもあります');
 assert.equal(duplicateShipping({...row,category:'消耗品費'},[{id:'o',billing_month:'2026-10-01',description:row.description}]),null);
 assert.match(duplicateShipping(row,[],true),/全部は確かめられません/,'上限を超えたら見落とさず要確認');
 for(const legacy of ['配送費（BD-NT220、2411）','配送料(BD-UT2200 、2411)','2411 BD-UT2200','2411'])
  assert.match(duplicateShipping(row,[{id:'o',billing_month:'2026-10-01',description:legacy}])??'',/2026年10月分/,'古い形の名前でも二重請求を見つける: '+legacy);
 for(const other of ['配送費（BD-UT2411X、2412）','送料2411円','BDZ-ZW2411','配送費（〒123-2411）'])
  assert.equal(duplicateShipping(row,[{id:'o',billing_month:'2026-10-01',description:other}]),null,'通番号でない数字は数えない: '+other);
});

test('同じ通番号の配送費がほかにもあれば、写真が合っていても要確認',async()=>{
 const twice=load({claim:{cached:true,reading:goodReading},rows:[receipt,{...receipt,id:'old',billing_month:'2026-10-01',storage_path:'s/2026-10/b.jpg'}]});
 const body=await (await twice.request()).json();
 assert.equal(body.results[0].status,'warn');assert.match(body.results[0].reasons.join(),/同じ通番号（2484）の配送費が別の領収書（2026年10月分・2026年11月分）にもあります|同じ通番号（2484）/);
});

test('2026-12-04 名前が決まっていない配送費は、写真の番号も渡して直し、直した名前で判定する',async()=>{
 const raw={...receipt,id:'u1',description:'着払い'};
 const reading={...goodReading,numbers:['7777-8888-9999']};
 const fixed=load({rows:[raw],claim:{cached:true,reading},applied:[{id:'u1',old:'着払い',new:'配送費（BDZ-ZW1500、2513）'}]});
 const body=await (await fixed.request()).json();
 const call=fixed.state.rpc.find(c=>c.name==='apply_shipping_receipt_labels');
 assert.equal(call.args.p_month,'2026-11-01');assert.equal(JSON.stringify(call.args.p_items),JSON.stringify([{id:'u1',numbers:['777788889999']}]));
 assert.equal(body.renamed,1);assert.equal(body.results[0].status,'ok');assert.equal(body.results[0].entry.description,'配送費（BDZ-ZW1500、2513）');
 assert.match(body.results[0].notes.join(),/名前を自動で直しました（元：着払い）/);
 const unknown=load({rows:[raw],claim:{cached:true,reading:goodReading},applied:[]});
 const left=await (await unknown.request()).json();
 assert.equal(left.renamed,0);assert.equal(left.results[0].status,'warn');assert.match(left.results[0].reasons.join(),/型番、通番号/);
 const named=load({claim:{cached:true,reading:goodReading}});const kept=await (await named.request()).json();
 assert.ok(named.state.rpc.some(c=>c.name==='apply_shipping_receipt_labels'),'形が合っていても中身を確かめる');
 assert.equal(kept.renamed,0);assert.equal(kept.results[0].entry.description,'配送費（BDZ-ZW1500、2484）');
 const typo=load({rows:[{...receipt,id:'t1',description:'配送費（BDZ-ZW150、2484）'}],claim:{cached:true,reading:goodReading},applied:[{id:'t1',old:'配送費（BDZ-ZW150、2484）',new:'配送費（BDZ-ZW1500、2484）'}]});
 const fixedTypo=await (await typo.request()).json();assert.equal(fixedTypo.results[0].entry.description,'配送費（BDZ-ZW1500、2484）');
 const failed=load({rows:[raw],claim:{cached:true,reading:goodReading},applyError:{message:'x'}});
 assert.equal((await failed.request()).status,502);
});

test('2026-12-04 一部の品物だけの立替は、品物の行（税抜きなら税込み）で金額を照合する',()=>{
 const musashi={...goodReading,amount:3753,cod:'unknown',carrier:'none',summary:'ホームセンタームサシ 領収証',tax_mode:'excluded',
  items:[{name:'布テープ50幅5巻',amount:1456,reduced:false},{name:'巻きﾀﾞﾝﾎﾞｰﾙ',amount:1680,reduced:false},{name:'クラフトテープ1巻',amount:276,reduced:false}]};
 const box={...receipt,category:'梱包資材費',description:'巻きダンボール',amount:1848,spent_on:'2026-11-16'};
 const ok=judgeReceipt(box,musashi);assert.equal(ok.status,'ok');assert.match(ok.notes.join(),/1,680円＋税10%＝1,848円/);
 assert.equal(judgeReceipt({...box,amount:1680},musashi).status,'ok','行の金額そのままでも一致');
 assert.equal(judgeReceipt({...box,amount:1849},musashi).status,'warn','どの行とも合わなければ要確認');
 assert.equal(judgeReceipt(box,{...musashi,tax_mode:'included'}).status,'warn','税込み表示なら税を足さない');
 assert.equal(judgeReceipt({...box,amount:3753},musashi).status,'ok','合計と同じなら今までどおり一致');
 assert.equal(judgeReceipt({...box,description:'布テープ50幅5巻',amount:1601},musashi).status,'ok','品名が合う行（布テープ 1,456円＋税）');
 assert.equal(judgeReceipt({...box,description:'テープ',amount:1601},musashi).status,'warn','短すぎる・複数の行に合う品名は使わない');
 assert.equal(judgeReceipt({...box,description:'巻きダンボール',amount:1848},{...musashi,items:[...musashi.items,{name:'巻きダンボール大',amount:1680,reduced:false}]}).status,'warn','合う行が2つあれば決めない');
 assert.equal(judgeReceipt({...box,description:'梱包資材',amount:1848},musashi).status,'warn','品名が合わなければ金額が合っても一致にしない');
 assert.equal(judgeReceipt({...box,description:'★巻き＊ダンボール♪'},musashi).status,'ok','記号はそろえて比べる');
 assert.equal(judgeReceipt({...box,amount:1814},{...musashi,items:[{name:'巻きダンボール',amount:1680,reduced:true}]}).status,'ok','軽減税率の品物は8%');
 assert.equal(judgeReceipt({...box,amount:1848},{...musashi,items:[{name:'巻きダンボール',amount:1680,reduced:true}]}).status,'warn','軽減税率の品物に10%は足さない');
 assert.equal(judgeReceipt({...receipt,amount:1848,description:'配送費（巻きダンボール、2484）'},{...musashi,cod:'explicit'}).status,'warn','配送費は行の金額を使わない');
});

test('2026-12-04 納品の個数と着払いの送料の請求漏れを文にする',async()=>{
 const {exports:{deliveryCheck}}=load();
 assert.equal(deliveryCheck({invoice:false},false),null,'請求書がなければ出さない');
 const ok=deliveryCheck({invoice:true,invoice_count:22,now_count:22,missing:[],extra:[],cod_without_shipping:[]},false);
 assert.equal(ok.status,'ok');assert.match(ok.notes.join(),/22件は今の記録と同じ/);
 const diff=deliveryCheck({invoice:true,invoice_count:21,now_count:22,missing:['2550'],extra:[],cod_without_shipping:[]},false);
 assert.equal(diff.status,'warn');assert.equal(diff.count,1);assert.match(diff.reasons.join(),/請求書 21件・今の記録 22件。請求書にない通番号：2550/);
 const cod=deliveryCheck({invoice:true,invoice_count:22,now_count:22,missing:[],extra:[],cod_without_shipping:[{serial:'2447',lot_seq:2447,model:'BD-WW1200'}]},false);
 assert.equal(cod.status,'warn');assert.equal(cod.count,1);
 const two=deliveryCheck({invoice:true,invoice_count:20,now_count:22,missing:['2550','2551'],extra:[],cod_without_shipping:[{lot_seq:1,model:'A'},{lot_seq:2,model:'B'}]},false);assert.equal(two.count,4,'品物の数で数える');
 assert.equal(deliveryCheck({invoice:true,review_edited:true,invoice_count:19,now_count:22,missing:[],extra:[],cod_without_shipping:[]},false).count,3,'編集済みは数量の差で数える');
 const edited=deliveryCheck({invoice:true,review_edited:true,invoice_count:22,now_count:22,missing:[],extra:[],cod_without_shipping:[]},false);assert.equal(edited.status,'ok');assert.match(edited.notes.join(),/数量の合計で比べています/);assert.match(cod.reasons.join(),/送料（配送費）がどの月にも請求されていません：BD-WW1200、2447/);
 assert.equal(deliveryCheck(null,true).status,'warn','確かめられなければ要確認');
 assert.match(deliveryCheck({invoice:true,invoice_count:1,now_count:1,missing:[],extra:[],cod_without_shipping:[{lot_seq:2447,model:'BD-WW1200'}]},false,new Map([['2447',true]])).reasons.join(),/BD-WW1200、2447（ヤフオクでも送料は着払い）/);
 const {exports:{auctionShippingCode}}=load();
 assert.equal(auctionShippingCode('{"auctionId":"d1249694432","x":1,"shippingUlt":{"a":1,"shippingInputCode":"arrival"}}','d1249694432'),'arrival');
 assert.equal(auctionShippingCode('{"auctionId":"d1249694432","x":1},{"auctionId":"z1111111111","shippingUlt":{"shippingInputCode":"arrival"}}','d1249694432'),null,'別の商品の区切りの値は読まない');
 assert.equal(auctionShippingCode('{"auctionId":"d1249694432","shippingUlt":{"shippingInputCode":"weird"}}','d1249694432'),null,'意味の分からない値は読まない');
 assert.equal(auctionShippingCode('{"auctionId":"d1249694432","shippingUlt":{"shippingInputCode":"now"}}','d1249694432'),'now');
 assert.match(deliveryCheck({invoice:true,invoice_count:1,now_count:1,missing:[],extra:[],cod_without_shipping:[{lot_seq:2447,model:'X'}]},false,new Map([['2447',false]])).reasons.join(),/着払いではない。メモを確認/);
 const gap=load({claim:{cached:true,reading:goodReading},delivery:{invoice:true,invoice_count:1,now_count:1,missing:[],extra:[],cod_without_shipping:[{lot_seq:2447,model:'BD-WW1200'}]},
  auctionItems:[{lot_seq:2447,marketplace_item_id:'d1249694432'}],auctionHtml:'{"auctionId":"d1249694432","shippingUlt":{"shippingInputCode":"arrival"}}'});
 const gapBody=await (await gap.request()).json();
 assert.match(gapBody.invoice.reasons.join(),/2447（ヤフオクでも送料は着払い）/);assert.deepEqual(gap.state.pages,['https://auctions.yahoo.co.jp/jp/auction/d1249694432']);
 const call=load({claim:{cached:true,reading:goodReading}});const body=await (await call.request()).json();
 assert.ok(call.state.rpc.some(c=>c.name==='invoice_delivery_check'&&c.args.p_month==='2026-11-01'));
 assert.ok('invoice' in body);
});

test('読み取り結果の形を確かめる',()=>{
 assert.deepEqual(JSON.parse(JSON.stringify(parseReading(goodReading))),goodReading);
 for(const bad of [null,{...goodReading,amount:-1},{...goodReading,amount:1.5},{...goodReading,cod:'maybe'},{...goodReading,carrier:'x'},{...goodReading,readable:'yes'}])assert.equal(parseReading(bad),null);
 assert.equal(parseReading({...goodReading,date:'11/16'}).date,'');
 assert.equal(parseReading({...goodReading,label_expiry:'2026-02-31'}).label_expiry,'','実在しない日付は使わない');
 assert.equal(parseReading({...goodReading,label_expiry:'2026-11-26'}).label_expiry,'2026-11-26');
 assert.deepEqual([...parseReading({...goodReading,numbers:['1234-5678-9012','03-1234','1234-5678-9012',5,'abcd efgh 12']}).numbers],['123456789012','ABCDEFGH12'],'番号は英数字だけ・8文字以上・重複なし');
 assert.deepEqual([...parseReading({...goodReading,numbers:undefined}).numbers],[]);
 const parsed=parseReading({...goodReading,items:[{name:'a\n<b>',amount:100,reduced:true},{name:'x',amount:-5},{name:'y',amount:1.5},{name:'',amount:10},'bad'],tax_mode:'maybe'});
 assert.equal(JSON.stringify(parsed.items),JSON.stringify([{name:'a  b',amount:100,reduced:true}]));assert.equal(parsed.tax_mode,'unknown');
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
 const body=await res.json();assert.equal(body.results[0].status,'ok');assert.equal(body.results[0].entry.description,'配送費（BDZ-ZW1500、2484）');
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

// 2026-12-04 ユーザー指示：写真で着払いと分からなくても、その通番号の品物のコメントが着払いなら一致
test('通番号の品物のコメントが着払いなら、写真に着払いの文字がなくても一致',async()=>{
 const yamatoNo={...goodReading,cod:'no',carrier:'yamato',summary:'ヤマト運輸の領収書'};
 const ok=judgeReceipt(receipt,yamatoNo,true);assert.equal(ok.status,'ok');assert.match(ok.notes.join(),/2484の商品のコメントに着払い/);
 assert.equal(judgeReceipt(receipt,yamatoNo,false).status,'warn','コメントに着払いがなければ要確認のまま');
 assert.equal(judgeReceipt({...receipt,amount:1500},yamatoNo,true).status,'warn','金額が違えば要確認');
 const hit=load({claim:{cached:true,reading:yamatoNo},codItems:[{lot_seq:2484}]});
 const body=await (await hit.request()).json();assert.equal(body.results[0].status,'ok');
 assert.deepEqual(JSON.parse(JSON.stringify(hit.state.inQueries)),[{table:'items',column:'lot_seq',value:[2484]}]);
 assert.deepEqual(JSON.parse(JSON.stringify(hit.state.itemEq)),[['deliverer_id',staffId],['is_accessory',false]],'この担当者の本体だけ');
 const miss=load({claim:{cached:true,reading:yamatoNo},codItems:[]});assert.equal((await (await miss.request()).json()).results[0].status,'warn');
 const none=load({rows:[{...receipt,category:'梱包資材費'}],claim:{cached:true,reading:goodReading}});await none.request();assert.equal(none.state.inQueries,undefined,'配送費がなければ品物は読まない');
});

// 2026-12-04 ユーザー指示：メモに着払いがなければ、ヤフオクの商品ページの送料が着払いかも見る
test('メモに着払いがなくても、ヤフオクの商品ページの送料が着払いなら一致',async()=>{
 const yamatoNo={...goodReading,cod:'no',carrier:'yamato',summary:'ヤマト運輸の領収書'};
 const page=load({claim:{cached:true,reading:yamatoNo},codItems:[],auctionItems:[{lot_seq:2484,marketplace_item_id:'c1253170785'}],auctionHtml:'{"auctionId":"c1253170785","shippingUlt":{"shipSchedule":7,"shippingInputCode":"arrival","numOtherDelivery":1}}'});
 const body=await (await page.request()).json();
 assert.equal(body.results[0].status,'ok');assert.match(body.results[0].notes.join(),/2484のヤフオクの商品ページで送料が着払い/);
 assert.deepEqual(page.state.pages,['https://auctions.yahoo.co.jp/jp/auction/c1253170785']);
 const prepaid=load({claim:{cached:true,reading:yamatoNo},codItems:[],auctionItems:[{lot_seq:2484,marketplace_item_id:'c1253170785'}],auctionHtml:'{"auctionId":"c1253170785","shippingUlt":{"shippingInputCode":"postage"}}'});
 assert.equal((await (await prepaid.request()).json()).results[0].status,'warn','着払いでなければ要確認');
 const down=load({claim:{cached:true,reading:yamatoNo},codItems:[],auctionItems:[{lot_seq:2484,marketplace_item_id:'c1253170785'}],auctionStatus:500});
 assert.equal((await (await down.request()).json()).results[0].status,'warn','開けなければ要確認のまま');
 const other=load({claim:{cached:true,reading:yamatoNo},codItems:[],auctionItems:[{lot_seq:2484,marketplace_item_id:'c1253170785'}],auctionHtml:'{"auctionId":"x9999999999","shippingUlt":{"shippingInputCode":"arrival"}}'});
 assert.equal((await (await other.request()).json()).results[0].status,'warn','別の商品のデータには反応しない');
 const loose=load({claim:{cached:true,reading:yamatoNo},codItems:[],auctionItems:[{lot_seq:2484,marketplace_item_id:'c1253170785'}],auctionHtml:'{"auctionId":"c1253170785","x":{"shippingInputCode":"arrival"}}'});
 assert.equal((await (await loose.request()).json()).results[0].status,'warn','送料の設定の外の文字には反応しない');
 const moved=load({claim:{cached:true,reading:yamatoNo},codItems:[],auctionItems:[{lot_seq:2484,marketplace_item_id:'c1253170785'}],auctionStatus:302,auctionHtml:'{"auctionId":"c1253170785","shippingUlt":{"shippingInputCode":"arrival"}}'});
 assert.equal((await (await moved.request()).json()).results[0].status,'warn','転送は追わない');
 const bad=load({claim:{cached:true,reading:yamatoNo},codItems:[],auctionItems:[{lot_seq:2484,marketplace_item_id:'../evil'}],auctionHtml:'"shippingInputCode":"arrival"'});
 await bad.request();assert.equal(bad.state.pages,undefined,'形の違う商品IDのページは開かない');
 const photo=load({claim:{cached:true,reading:goodReading},auctionItems:[{lot_seq:2484,marketplace_item_id:'c1253170785'}]});
 await photo.request();assert.equal(photo.state.pages,undefined,'写真で着払いと分かれば商品ページは見ない');
});

// 2026-12-06 ユーザー指示：ほかの月で請求した領収書がこの月にも登録されていたら（請求対象外でも）エラー（要確認）。
test('二重の領収書は請求書全体の要確認に出す',async()=>{
 const {exports:{duplicateCheck}}=load();
 const ok={status:'ok',reasons:[],notes:['納品の個数 13件は今の記録と同じ'],count:0};
 assert.equal(duplicateCheck(ok,[],false),ok,'なければそのまま');
 const two=duplicateCheck(ok,[{spent_on:'2026-10-17',amount:1020,category:'配送費',included:false,other_month:'2026-10-01',other_approved:true},
  {spent_on:'2026-10-15',amount:1848,category:'梱包資材費',included:true,other_month:'2026-10-01',other_approved:false}],false);
 assert.equal(two.status,'warn');assert.equal(two.count,2,'領収書の数で数える');
 assert.match(two.reasons.join(),/二重の領収書）：10\/17・1,020円・配送費（2026年10月分で清算済み。この月は請求対象外）／10\/15・1,848円・梱包資材費（2026年10月分で請求済み。この月も請求に入っている）/);
 assert.equal(duplicateCheck(null,[{spent_on:'2026-10-17',amount:1020,other_month:'2026-10-01'}],false).status,'warn','請求書全体の確認がなくても出す');
 assert.equal(duplicateCheck(ok,null,true).status,'warn','確かめられなければ要確認');
 // 照合の流れ：立替がすべて請求対象外（照合する明細なし）でも、二重の領収書があれば要確認になる
 const {request,state}=load({rows:[],delivery:{invoice:true,invoice_count:13,now_count:13,missing:[],extra:[],cod_without_shipping:[]},
  duplicates:[{spent_on:'2026-10-31',amount:1320,category:'配送費',included:false,other_month:'2026-10-01',other_approved:true}]});
 const body=await (await request()).json();
 assert.equal(JSON.stringify(state.rpc.find(c=>c.name==='invoice_duplicate_receipts').args),JSON.stringify({p_staff:staffId,p_month:'2026-11-01'}));
 assert.equal(body.invoice.status,'warn');assert.equal(body.invoice.count,1);assert.match(body.invoice.reasons.join(),/10\/31・1,320円/);
});

// 2026-12-06 ユーザー指示：二重の領収書は、品物の行で一致していても、その明細の行を要確認にする（土井さんの巻きダンボール）。
test('二重の領収書は明細の行も要確認',async()=>{
 const {request}=load({rows:[{...receipt,id:'r1'}],delivery:{invoice:true,invoice_count:1,now_count:1,missing:[],extra:[],cod_without_shipping:[]},
  duplicates:[{id:'r1',spent_on:receipt.spent_on,amount:1960,category:'配送費',included:true,other_month:'2026-10-01',other_approved:true}]});
 const body=await (await request()).json();
 assert.equal(body.results[0].status,'warn');
 assert.match(body.results[0].reasons.join(),/2026年10月分の請求にも入っている領収書です（二重請求・清算済み）/);
 assert.match(body.invoice.reasons.join(),/この月も請求に入っている/);
});
