// 3アプリ化 第4段階：担当者の並び・選択肢を DB の列で決めても、長部のアプリでは今までのコードの一覧と同じ結果になること。
// お二人のアプリで新しい担当者（一覧に無いコード）を足しても、並び順を入れれば選択肢に出ること。
const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),assert=require('node:assert/strict');
const out=ts.transpileModule(fs.readFileSync('packages/shared/src/staffNames.ts','utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const ctx={exports:{}};vm.runInNewContext(out,ctx);const s=ctx.exports;
// 長部の本番の担当者（2026-12-17 時点の code・role・is_active）
const base=[['AA','admin',true],['BB','deliverer',false],['CC','deliverer',false],['DD','deliverer',true],['EE','purchaser',true],['FF','deliverer',true],['GG','deliverer',true],['HH','deliverer',true],['II','deliverer',true],['JJ','deliverer',true],['KK','deliverer',true],['LL','deliverer',true],['MM','deliverer',true],['NN','deliverer',false],['OO','admin',true]]
  .map(([code,role,is_active])=>({id:code,code,name:code,display_name:null,role,is_active}));
const order={AA:1,DD:2,EE:3,HH:4,II:5,KK:6,LL:7,MM:8};
const withDb=base.map(r=>({...r,roster_order:order[r.code]??null,assignable:!['KK','OO'].includes(r.code),inventory_purchaser:['AA','OO'].includes(r.code)}));
const codes=rows=>rows.map(r=>r.code).join(',');
for(const purpose of ['roster','assignee']){
  assert.equal(codes(s.deliveryStaffOptions(withDb,purpose)),codes(s.deliveryStaffOptions(base,purpose)),purpose+' が今までと同じ');
}
assert.equal(s.inventoryPurchaserOptions(withDb).map(o=>o.id).join(','),s.inventoryPurchaserOptions(base).map(o=>o.id).join(','),'仕入担当の絞り込みが今までと同じ');
assert.equal(s.inventoryPurchaserOptions(withDb).map(o=>o.id).join(','),'AA,OO');
assert.equal(codes(s.deliveryStaffOptions(withDb,'assignee')),'AA,DD,HH,II,LL,MM','長部のアプリの納品担当者の選択肢');
// お二人のアプリ：本人（II）が管理者、新しい担当者 PP・QQ
const tenant=[{id:'II',code:'II',name:'久保田真由',display_name:null,role:'admin',is_active:true,roster_order:1,assignable:true,inventory_purchaser:true},
  {id:'PP',code:'PP',name:'新しい人',display_name:null,role:'deliverer',is_active:true,roster_order:2,assignable:true,inventory_purchaser:false},
  {id:'QQ',code:'QQ',name:'外の会社',display_name:null,role:'deliverer',is_active:true,roster_order:3,assignable:false,inventory_purchaser:false},
  {id:'AA',code:'AA',name:'長部一輝',display_name:null,role:'admin',is_active:true,roster_order:null,assignable:false,inventory_purchaser:false}];
assert.equal(codes(s.deliveryStaffOptions(tenant)),'II,PP,QQ,AA','一覧に無いコードの人も並び順で出る');
assert.equal(codes(s.deliveryStaffOptions(tenant,'assignee')),'II,PP','選べない人は出ない');
assert.equal(s.inventoryPurchaserOptions(tenant).map(o=>o.id).join(','),'II');
// 「Amazon価格改定」で入れる仕入担当者：本人だけ。辞めた石川（EE）の分は長部（AA）に入る（2026-12-31）
const own=(rows,id)=>s.ownPurchaserOptions(rows,id).map(o=>o.id).join(',');
for(const rows of [withDb,base]){assert.equal(own(rows,'AA'),'AA,EE');assert.equal(own(rows,'OO'),'OO');assert.equal(own(rows,'DD'),'','選択肢にいない人は絞り込まない');}
assert.equal(own(tenant,'II'),'II');assert.equal(own(tenant,'AA'),'','別のアプリでは長部を決め打ちしない');
console.log('担当者の並び・選択肢：OK');
