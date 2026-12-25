// 2026-12-25 ユーザー指示：メルカリShopsの注文番号を商品IDにした行でも、↗で仕入先（注文画面）を開ける。
const fs=require('node:fs'),assert=require('node:assert/strict');
const src=fs.readFileSync('packages/shared/src/noticeUrl.ts','utf8').replace(/export function/,'function').replace(/:string\|null/g,'').replace(/:\[string\[\],RegExp,string\]\[\]/,'');
const noticeProductUrl=new Function(src+';return noticeProductUrl;')();
assert.equal(noticeProductUrl('メルカリ','2Jb9BJppVtmPQu5AXJAFPA',null),'https://mercari-shops.com/orders/2Jb9BJppVtmPQu5AXJAFPA');
assert.equal(noticeProductUrl('メルカリ','m12345678901',null),'https://jp.mercari.com/item/m12345678901');
assert.equal(noticeProductUrl('ヤフオク','2Jb9BJppVtmPQu5AXJAFPA',null),null,'ほかのサイトには当てない');
assert.equal(noticeProductUrl('メルカリ','2Jb9BJpp',null),null,'長さが違うものは当てない');
assert.match(fs.readFileSync('apps/delivery/src/components/TaskCard.tsx','utf8'),/'メルカリ': \['mercari\.com', 'mercari-shops\.com'\]/);
console.log('PASS: mercari shops link');
