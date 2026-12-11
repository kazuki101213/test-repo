import assert from 'node:assert/strict';
import { findBidStock, bidStock } from './bid-stock.js';

const catalog = {
  bd: [
    { model: 'DMR-BRX2030', amazonStock: 1, stockLimit: 5 },
    { model: 'BDZ-FBT3000', amazonStock: 2, stockLimit: 2 },
    { model: 'DUP-1', amazonStock: 1, stockLimit: 5 },
    { model: 'DUP-1', amazonStock: 3, stockLimit: 5 },
    { model: 'BAD-1', amazonStock: 1, stockLimit: null },
  ],
  monitor: [{ model: 'VZ239HR', amazonStock: 0, stockLimit: 3 }],
};
assert.deepEqual({ ...findBidStock(catalog, 'DMR-BRX2030') }, { stock: 1, limit: 5 });
assert.deepEqual({ ...findBidStock(catalog, ' dmr-brx2030 ') }, { stock: 1, limit: 5 }, '大文字小文字・空白の違いは同じ');
assert.deepEqual({ ...findBidStock(catalog, 'ＶＺ２３９ＨＲ') }, { stock: 0, limit: 3 }, '全角も同じ');
assert.equal(findBidStock(catalog, 'DUP-1'), null, '同じ型番で数字が違うときは出さない');
assert.equal(findBidStock(catalog, 'BAD-1'), null, '上限が無いときは出さない');
assert.equal(findBidStock(catalog, 'NONE'), null);
assert.equal(findBidStock(catalog, ''), null);
assert.equal(findBidStock({ bd: [] }, 'X'), null);

let calls = 0, t = 0;
const fetcher = async (url, opts) => { calls++; assert.ok(url.endsWith('/functions/v1/public-bid-catalog')); assert.equal(opts.headers.apikey, 'k'); return { ok: true, json: async () => catalog }; };
assert.deepEqual({ ...await bidStock('BDZ-FBT3000', 'https://x', 'k', fetcher, () => t) }, { stock: 2, limit: 2 });
t = 60_000; await bidStock('VZ239HR', 'https://x', 'k', fetcher, () => t);
assert.equal(calls, 1, '5分以内は読み直さない');
t = 6 * 60_000; await bidStock('VZ239HR', 'https://x', 'k', fetcher, () => t);
assert.equal(calls, 2, '5分を過ぎたら読み直す');
console.log('bid-stock ok');
