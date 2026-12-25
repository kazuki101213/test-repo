// 2026-12-25 ユーザー指示：メルカリShopsの「↗」は、買った人しか見られない注文画面ではなく、誰でも見られる商品ページを開く。
const fs=require('node:fs'),assert=require('node:assert/strict');
const src=fs.readFileSync('packages/shared/src/noticeUrl.ts','utf8').replace(/export const shopsProductIds = new Map<string, string>\(\);\n/,'').replace(/export function/,'function').replace(/:string\|null/g,'').replace(/:\[string\[\],RegExp,string\]\[\]/,'');
const shopsProductIds=new Map([['2Jb9BJppVtmPQu5AXJAFPA','2JXXXXabcdef1234567890']]);
const noticeProductUrl=new Function('shopsProductIds',src+';return noticeProductUrl;')(shopsProductIds);
assert.equal(noticeProductUrl('メルカリ','2Jb9BJppVtmPQu5AXJAFPA','https://mercari-shops.com/orders/2Jb9BJppVtmPQu5AXJAFPA'),'https://jp.mercari.com/shops/product/2JXXXXabcdef1234567890','商品番号があれば商品ページ');
assert.equal(noticeProductUrl('メルカリ','2Jb3xtEwXyi7DGgE52jmgG','https://mercari-shops.com/orders/2Jb3xtEwXyi7DGgE52jmgG'),null,'商品番号がまだ無ければ注文画面に飛ばさず矢印なし');
assert.equal(noticeProductUrl('メルカリ','m12345678901',null),'https://jp.mercari.com/item/m12345678901');
assert.equal(noticeProductUrl('メルカリ','order_2JShPrHFbkfV4FVJfJm2UA','https://jp.mercari.com/shops/product/2JK2Dw74VNvQiiz8wGDNHH'),'https://jp.mercari.com/shops/product/2JK2Dw74VNvQiiz8wGDNHH','昔の行は保存した商品ページ');
assert.doesNotMatch(fs.readFileSync('packages/shared/src/noticeUrl.ts','utf8'),/mercari-shops\.com\/orders/);
assert.doesNotMatch(fs.readFileSync('apps/delivery/src/components/TaskCard.tsx','utf8'),/mercari-shops\.com/);
for(const p of ['apps/admin/src/App.tsx','apps/delivery/src/App.tsx'])assert.match(fs.readFileSync(p,'utf8'),/loadShopsProducts\(\)/);
console.log('PASS: mercari shops product link');
