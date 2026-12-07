const fs=require('fs'),vm=require('vm'),ts=require('typescript'),assert=require('node:assert/strict');
function moduleAt(file,imports={}){const c={exports:{},require:id=>imports[id]??({})};vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,c);return c.exports;}
const workflow=moduleAt('packages/shared/src/workflow.ts'),seller=moduleAt('packages/shared/src/seller.ts',{'./productCategory':moduleAt('packages/shared/src/productCategory.ts')});
const base={id:'one',sku:'2407-AAMM-20261012-1000',title:'ブルーレイレコーダー',model_no:'DBR-W508',marketplace:'ヤフオク',sales_channel:'メルカリ',planned_price:15981,condition:'非常に良い',deliverer_name:'MM 株式会社吉光'};
const keys=(status,extra={})=>Array.from(workflow.deliveryWorkflowButtons({...base,status,...extra}),button=>button.key);
assert.equal(workflow.deliveryWorkflowButtons({...base,status:'Amazon返送依頼'})[0].label,'発送依頼済');
assert.equal(workflow.deliveryWorkflowButtons({...base,status:'取引中'})[0].label,'発送');
for(const sales_channel of ['自己発送','自己発送1','自己発送2']){
 assert.equal(workflow.deliveryWorkflowButtons({...base,status:'取引中',sales_channel})[0].label,'自己発送');
 assert(!keys('取引中',{sales_channel,shipped_on:'2026-11-15'}).includes('selfShipping'));
 assert(!keys('出品中',{sales_channel}).includes('selfShipping'));
}
assert(!keys('取引中',{sales_channel:'FBA2'}).includes('selfShipping'));
for(const key of ['return_request_complete','inspection_complete','report','listing','listing_complete','shipping','supplier_return_complete','return_impossible','supplier_check','yahoo_instruction','compensation_complete','compensation_denied'])assert.equal(workflow.workflowButtonDirection(key),'forward',key);
for(const key of ['inspection_cancel','listing_cancel','return_request_cancel','supplier_return_cancel','report_cancel','trade_cancel','resell','send_back','yahoo_instruction_cancel'])assert.equal(workflow.workflowButtonDirection(key),'back',key);
for(const key of ['photos','packingPhotos','messages','comments','description'])assert.equal(workflow.workflowButtonDirection(key),undefined,key);
assert.deepEqual(keys('受取前'),['receive']);assert.equal(workflow.deliveryWorkflowButtons({...base,status:'受取前'})[0].label,'受取');assert(workflow.deliveryWorkflowButtons({...base,status:'受取前'})[0].confirmation.includes('取引メッセージ'));assert.equal(workflow.workflowButtonDirection('receive'),'forward');assert.deepEqual(keys('販売済'),[]);assert.deepEqual(keys('Amazon補填申請中'),['compensation_complete','work_complete']);
assert.deepEqual(keys('検品中'),['inspection_complete','report']);assert.deepEqual(keys('検品中',{marketplace:'Amazon返品'}),['inspection_complete','report','return_request_cancel']);
assert.equal(workflow.deliveryWorkflowButtons({...base,status:'検品中',marketplace:'動作品Amazon返品'})[1].label,'破損報告');
assert(keys('商品登録前').includes('listing'));assert(!keys('商品登録前').includes('listing_complete'));assert(keys('商品登録前',{sales_channel:'FBA'}).includes('listing_complete'));
assert(keys('商品登録前',{workflow_decision:'yahoo'}).includes('yahoo_instruction_cancel'));assert(!keys('商品登録前',{workflow_decision:'compensated'}).includes('inspection_cancel'));
// A Yahoo decision alone is not evidence that a malfunction reply exists.
assert(!keys('商品登録前',{workflow_decision:'yahoo',has_malfunction_reply:false}).includes('comments'));
assert(!keys('商品登録前',{workflow_decision:'yahoo'}).includes('comments'));
const replyButtons=workflow.deliveryWorkflowButtons({...base,status:'商品登録前',workflow_decision:'yahoo',has_malfunction_reply:true});
assert.equal(replyButtons.at(-2).label,'販売不可取消');
assert.equal(replyButtons.at(-1).label,'仕入担当者へメッセージ');
assert(!keys('商品登録前',{has_malfunction_reply:true}).includes('comments'));
assert(workflow.deliveryWorkflowButtons({...base,status:'動作不良'}).find(b=>b.key==='supplier_return_complete').disabled);assert(keys('動作不良',{supplier_contact_requested_at:'now'}).includes('supplier_return_complete'));
assert.deepEqual(keys('返品処理'),['supplier_return_cancel']);assert(!keys('返品処理',{marketplace:'Amazon返品'}).length);
assert(!keys('検品中',{is_accessory:true}).length);assert(keys('検品中',{is_accessory:true,sku:'2407c-AAMM-test'}).length);
assert.deepEqual(Array.from(workflow.managementWorkflowButtons('Amazon補填申請中'),x=>x.key),['send_back','compensation_complete','compensation_denied']);
const m=seller.sellerDefaults(base);assert.equal(m.price,12785);assert.equal(m.shippingMethod,'ゆうゆうメルカリ便');assert.equal(m.origin,'千葉県');assert.equal(m.dropoff,'ローソン');assert.equal(m.size,'100');
const y=seller.sellerDefaults({...base,sales_channel:'ヤフオク',deliverer_name:'コエル',condition:'可'});assert.equal(y.price,3197);assert.equal(y.shippingPayer,'購入者負担');assert.equal(y.shippingMethod,'おてがる配送（日本郵便）');assert.equal(y.auctionDays,3);assert.equal(y.closingHour,23);assert.equal(y.autoExtend,true);assert.equal(y.autoRelist,false);assert.equal(y.condition,'傷や汚れあり');
for(const [name,origin,dropoff] of [['石川秀樹','山梨県','ヤマト営業所'],['久保田ゆかり','愛媛県','セブンイレブン'],['久保田真由','愛媛県','セブンイレブン'],['土井','新潟県','セブンイレブン'],['新川','千葉県','セブンイレブン'],['吉光','千葉県','ローソン'],['コエル','埼玉県','ローソン']]){const value=seller.sellerDefaults({...base,deliverer_name:name});assert.equal(value.origin,origin);assert.equal(value.dropoff,dropoff);}
assert.equal(seller.sellerDefaults({...base,title:'液晶モニター',model_no:null}).size,'140');assert.equal(seller.sellerDefaults({...base,title:'ヘッドホン',model_no:null}).category,'小物');assert.equal(seller.sellerDefaults({...base,condition:null}).condition,'');
const parsed=seller.sellerDefaults({...base,description:'商品名（メルカリ）\n出品の商品名\n\n説明文\n説明の本文'});assert.equal(parsed.title,'出品の商品名');assert.equal(parsed.description,'説明の本文');
console.log('PASS: per-product state actions, reversals, compensation authority, exact seller presets, ceil pricing and saved listing text');

for(const channel of ['FBA','自己発送','メルカリ','ヤフオク']){
 for(const status of ['受取前','検品中','商品登録前','出品中','取引中','販売済']){
  const expected=channel==='FBA'?status==='商品登録前':status==='出品中';
  assert.equal(keys(status,{sales_channel:channel}).includes('packingPhotos'),expected,channel+':'+status);
 }
}
