// 2026-12-03：販売状態・販売先・仕入先のフィルターの並びと、Yahoo!フリマの統一・「その他」をなくしたことを確かめる。
const fs=require('node:fs'),path=require('node:path'),ts=require('typescript'),assert=require('node:assert/strict');
const dir='packages/shared/src',cache={};
function load(name){
 if(cache[name])return cache[name].exports;
 const module={exports:{}};cache[name]=module;
 const code=ts.transpileModule(fs.readFileSync(path.join(dir,name+'.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 new Function('exports','require','module',code)(module.exports,spec=>load(spec.replace(/^\.\//,'')),module);
 return module.exports;
}
const {INVENTORY_FILTER_GROUPS,matchesInventoryFilters,inventoryFiltersForQuery}=load('stateSearch');
const {SALES_DESTINATIONS,PURCHASE_SOURCES,salesDestinationFields,purchaseSourceFields}=load('marketplaceAccounts');
const {salesChannelLabel,siteDisplayName}=load('salesChannels');
const group=field=>[...INVENTORY_FILTER_GROUPS.find(g=>g.field===field).values];

assert.deepEqual(group('status'),['受取前','検品中','商品登録前','出品中','取引中','販売済','Amazon返送依頼','Amazon補填申請中','返品処理','動作不良'],'販売状態の並び');
assert.deepEqual(group('sales_channel'),['FBA','FBA1','FBA2','自己発送','自己発送1','自己発送2','メルカリ','メルカリ1','メルカリ2','ヤフオク','ヤフオク1','ヤフオク2','Yahoo!フリマ'],'販売先の並び');
const purchase=group('marketplace');
assert.deepEqual(purchase.slice(0,9),['メルカリ','メルカリ1','メルカリ2','ヤフオク','ヤフオク1','ヤフオク2','Yahoo!フリマ','Yahoo!フリマ1','Yahoo!フリマ2'],'仕入先の並び');
for(const bad of ['その他','ヤフフリ','PayPayフリマ']){
 assert.ok(!purchase.includes(bad),'仕入先に'+bad+'を出さない');
 assert.ok(!group('sales_channel').includes(bad),'販売先に'+bad+'を出さない');
 assert.ok(!PURCHASE_SOURCES.includes(bad),'仕入先の選択肢に'+bad+'を出さない');
 assert.ok(!SALES_DESTINATIONS.includes(bad),'販売先の選択肢に'+bad+'を出さない');
}

// 表示名
assert.equal(siteDisplayName('ヤフフリ'),'Yahoo!フリマ');
assert.equal(siteDisplayName('PayPayフリマ'),'Yahoo!フリマ');
assert.equal(siteDisplayName('メルカリ'),'メルカリ');
assert.equal(salesChannelLabel('ヤフフリ'),'Yahoo!フリマ');
assert.equal(salesChannelLabel('FBA'),'FBA1');
// 保存はデータベースの値に戻す
assert.equal(salesDestinationFields('Yahoo!フリマ').sales_channel,'ヤフフリ');
assert.equal(salesDestinationFields('FBA2').sales_channel,'FBA2');
assert.equal(salesDestinationFields('メルカリ1').sales_channel,'メルカリ');
assert.equal(purchaseSourceFields('Yahoo!フリマ').marketplace,'ヤフフリ');
assert.equal(purchaseSourceFields('Yahoo!フリマ2').marketplace,'ヤフフリ');
assert.equal(purchaseSourceFields('ラクマ').marketplace,'ラクマ');

// 画面側の絞り込み
const m=(item,filters)=>matchesInventoryFilters(item,filters);
for(const sc of ['FBA','FBA1','FBA2'])assert.ok(m({sales_channel:sc},{sales_channel:['FBA']}),'FBAは'+sc+'も含む');
assert.ok(!m({sales_channel:'自己発送1'},{sales_channel:['FBA']}),'FBAに自己発送は入らない');
for(const sc of ['自己発送','自己発送1','自己発送2'])assert.ok(m({sales_channel:sc},{sales_channel:['自己発送']}),'自己発送は'+sc+'も含む');
assert.ok(m({sales_channel:'FBA'},{sales_channel:['FBA1']}),'昔のFBAはFBA1');
assert.ok(!m({sales_channel:'FBA2'},{sales_channel:['FBA1']}),'FBA1にFBA2は入らない');
assert.ok(m({sales_channel:'メルカリ',sales_account_label:'メルカリ2'},{sales_channel:['メルカリ']}),'メルカリはアカウントを問わない');
assert.ok(m({sales_channel:'ヤフフリ'},{sales_channel:['Yahoo!フリマ']}),'販売先Yahoo!フリマ');
assert.ok(m({marketplace:'ヤフフリ'},{marketplace:['Yahoo!フリマ']}),'仕入先ヤフフリ→Yahoo!フリマ');
assert.ok(m({marketplace:'PayPayフリマ'},{marketplace:['Yahoo!フリマ']}),'仕入先PayPayフリマ→Yahoo!フリマ');
assert.ok(m({marketplace:'ヤフフリ',purchase_account_label:'Yahoo!フリマ2'},{marketplace:['Yahoo!フリマ2']}),'Yahoo!フリマ2');
assert.ok(!m({marketplace:'ヤフフリ',purchase_account_label:'Yahoo!フリマ1'},{marketplace:['Yahoo!フリマ2']}),'Yahoo!フリマ1は2に入らない');
assert.ok(m({status:'Amazon返送依頼'},{status:['Amazon返送依頼']}),'状態');

// データベースへ渡す形
assert.deepEqual(inventoryFiltersForQuery({sales_channel:['FBA'],status:['出品中']}),{sales_channel:['FBA','FBA1','FBA2'],status:['出品中']});
assert.deepEqual(inventoryFiltersForQuery({sales_channel:['自己発送','FBA1']}).sales_channel,['自己発送','自己発送1','自己発送2','FBA1']);
assert.deepEqual(inventoryFiltersForQuery({marketplace:['Yahoo!フリマ','Yahoo!フリマ1']}).marketplace,['ヤフフリ','PayPayフリマ','Yahoo!フリマ1']);
assert.deepEqual(inventoryFiltersForQuery({}),{});
console.log('フィルターの選択肢：OK');
