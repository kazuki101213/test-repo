const fs=require('node:fs'),ts=require('typescript'),vm=require('node:vm'),assert=require('node:assert/strict');
const ctx={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync('apps/admin/src/mercariSearch.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,ctx);
const {mercariSearchUrl}=ctx.exports;
// 2026-12-05 拡張機能と同じ範囲：下限＝仕入れ目標の0.5倍、上限＝販売想定の1.2倍（切り上げ）、新しい順。例：販売6,980円・仕入3,734円 → 1,867〜8,376円。
assert.equal(mercariSearchUrl('EZ3582',{market:6980,target:3734}),'https://jp.mercari.com/search?keyword=EZ3582&price_min=1867&price_max=8376&sort=created_time&order=desc');
assert.equal(mercariSearchUrl('EZ3582',{market:6980,target:null}),'https://jp.mercari.com/search?keyword=EZ3582&price_max=8376&sort=created_time&order=desc');
assert.equal(mercariSearchUrl('EZ3582',{market:null,target:3734}),'https://jp.mercari.com/search?keyword=EZ3582');
assert.equal(mercariSearchUrl('Vixen　ポラリエ U',{market:10000,target:5001}),'https://jp.mercari.com/search?keyword='+encodeURIComponent('Vixen ポラリエ U')+'&price_min=2501&price_max=12000&sort=created_time&order=desc');
assert.equal(mercariSearchUrl('EZ3582'),'https://jp.mercari.com/search?keyword=EZ3582');
assert.equal(mercariSearchUrl(' ＥＣＭ－Ｇ1 '),'https://jp.mercari.com/search?keyword=ECM-G1');
assert.equal(mercariSearchUrl('Vixen　ポラリエ U'),'https://jp.mercari.com/search?keyword='+encodeURIComponent('Vixen ポラリエ U'));
const page=fs.readFileSync('apps/admin/src/pages/Products.tsx','utf8');
assert(page.includes("href={mercariSearchUrl(p.model_no, { market: p.list_price, target: p.target_cost })}")&&page.includes('をメルカリで検索'),'Model number cell links to Mercari search');
console.log('PASS: model number links to Mercari search results');
