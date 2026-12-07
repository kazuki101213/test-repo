// 2026-12-07 ユーザー指示：納品アプリの予備で、商品IDの右に仕入先の商品ページを開く「↗」（取引画面ではない）。
const fs=require('node:fs'),assert=require('node:assert/strict');
const src=fs.readFileSync('apps/delivery/src/pages/Spares.tsx','utf8');
assert.equal((src.match(/<SpareProductLink row=\{row\} \/>/g)||[]).length,2,'パソコンの表とスマホの一覧の両方に矢印');
assert.match(src,/\{row\.marketplace_item_id \|\| '—'\}<SpareProductLink/);
assert.match(src,/商品ID：\{row\.marketplace_item_id\}<SpareProductLink/);
assert.match(src,/noticeProductUrl\(row\.marketplace, row\.marketplace_item_id, null\)/,'商品ページのURL（取引画面ではない）');
assert.match(src,/className="inventory-inline-link"[^>]*target="_blank" rel="noopener noreferrer"[^>]*><span className="external-link-arrow"/);
assert.doesNotMatch(src,/transaction/);
console.log('PASS: delivery spare product link');
