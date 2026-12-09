// 2026-12-09：画面の縮小（appFit の zoom）が印刷に掛かり、幅1280〜1919pxのPCで商品ラベルが75%で印刷された。
// 印刷では縮めないこと、縮めていない画面（幅1920px以上・1280px未満）では何も変わらないことを確かめる。
const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),assert=require('node:assert/strict');
const src=ts.transpileModule(fs.readFileSync('packages/shared/src/appFit.ts','utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
function run(width){
 const styles=[],props={},root={dataset:{},style:{zoom:'',setProperty:(k,v)=>props[k]=v,removeProperty:k=>delete props[k],getPropertyValue:k=>props[k]??''}};
 const document={documentElement:root,head:{appendChild:n=>styles.push(n)},createElement:()=>({dataset:{},textContent:''})};
 const ctx={exports:{},document,window:{innerWidth:width,innerHeight:900,addEventListener(){}}};
 vm.runInNewContext(src,ctx);
 return {root,styles,ctx};
}
for(const width of [1280,1366,1440,1600,1919]){
 const {root,styles,ctx}=run(width);
 assert.equal(root.style.zoom,String(ctx.exports.appFitScaleFor(width)),`幅${width}pxでは画面を縮める`);
 assert.ok('appFit' in root.dataset);
 assert.equal(styles.length,1,'印刷用の決まりを1つ入れる');
 const rule=styles[0].textContent;
 assert.match(rule,/^@media print\s*\{\s*html\[data-app-fit\]\s*\{[^}]*\}\s*\}$/,'印刷のときだけ、縮めている画面にだけ当てる');
 for(const decl of [/zoom:\s*1\s*!important/,/--app-fit:\s*1\s*!important/,/--app-vw:\s*1vw\s*!important/,/--app-vh:\s*1dvh\s*!important/])
  assert.match(rule,decl,`印刷では縮めていないときの値に戻す：${decl}`);
}
for(const width of [1024,1279,1920,2560]){
 const {root}=run(width);
 assert.equal(root.style.zoom,'',`幅${width}pxでは画面を縮めない`);
 assert.ok(!('appFit' in root.dataset),'縮めていないときは印刷用の決まりも当たらない');
}
assert.equal(run(1440).ctx.exports.appFitScaleFor(1440),0.75);
console.log('verify-app-fit-print: ok');
