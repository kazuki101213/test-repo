import test from 'node:test';
import assert from 'node:assert/strict';
import { followTargets, followPrice, listingPrices, writeListingPrice, conditionKey } from './listing-price.js';

const item = (id, lot, over = {}) => ({ id, sku: lot + '-AAII-20261201-1000', lot_seq: lot, created_at: '2026-12-01T00:00:00Z',
  asin: 'B000TEST01', condition: '非常に良い', status: '出品中', sales_channel: 'FBA2', is_accessory: false, ...over });

function fakeCall(items, prices, { verify = true } = {}) {
  const writes = [];
  const call = async (path, options = {}) => {
    if (path.startsWith('/rest/v1/items?')) {
      const q = new URLSearchParams(path.split('?')[1]);
      let rows = items;
      if (q.get('id')) rows = rows.filter(r => 'eq.' + r.id === q.get('id'));
      if (q.get('asin')) rows = rows.filter(r => 'eq.' + r.asin === q.get('asin'));
      if (q.get('status')) rows = rows.filter(r => 'eq.' + r.status === q.get('status'));
      return rows;
    }
    const body = JSON.parse(options.body);
    if (body.action === 'read') return { rows: body.itemIds.map(id => ({ id, accountId: 'amazon-2', sellerSku: 'S-' + id, price: prices[id] })) };
    if (body.action === 'market') return { byCondition: { very_good: 9000 }, lowest: 8000, buyBox: 9500 };
    if (body.action === 'write') {
      assert.equal(body.expectedPrice, prices[body.itemId]);
      writes.push([body.itemId, body.price]);
      if (verify) prices[body.itemId] = body.price;
      return { accepted: true, verified: verify };
    }
    throw new Error('unexpected');
  };
  return { call, writes };
}

test('follow targets are newer same ASIN and condition only', () => {
  const a = item('a', 2600), b = item('b', 2650), c = item('c', 2700, { condition: '良い' });
  assert.deepEqual(followTargets(a, [a, b, c]).map(r => r.id), ['b']);
  assert.deepEqual(followTargets(b, [a, b, c]), []);
  assert.equal(followPrice(1000, 1), 1002);
  assert.equal(conditionKey('良い'), 'good');
});

test('listing prices returns rows with current prices and market', async () => {
  const { call } = fakeCall([item('a', 2600), item('b', 2650, { sales_channel: 'メルカリ' })], { a: 12000 });
  const result = await listingPrices('B000TEST01', call);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].price, 12000);
  assert.equal(result.rows[0].conditionKey, 'very_good');
  assert.equal(result.market.lowest, 8000);
});

test('writing the older one also sets the newer one to +1 yen', async () => {
  const { call, writes } = fakeCall([item('a', 2600), item('b', 2650), item('c', 2700)], { a: 12000, b: 13000, c: 14000 });
  const result = await writeListingPrice({ asin: 'B000TEST01', itemId: 'a', accountId: 'amazon-2', sellerSku: 'S-a', expectedPrice: 12000, price: 11000 }, call);
  assert.deepEqual(writes, [['a', 11000], ['b', 11001], ['c', 11002]]);
  assert.equal(result.verified, true);
  assert.deepEqual(result.done.map(d => d.serial), ['2650', '2700']);
});

test('unverified main write does not touch the newer one', async () => {
  const { call, writes } = fakeCall([item('a', 2600), item('b', 2650)], { a: 12000, b: 13000 }, { verify: false });
  const result = await writeListingPrice({ asin: 'B000TEST01', itemId: 'a', accountId: 'amazon-2', sellerSku: 'S-a', expectedPrice: 12000, price: 11000 }, call);
  assert.deepEqual(writes, [['a', 11000]]);
  assert.equal(result.verified, false);
});

test('an item of another ASIN cannot be written from this page', async () => {
  const { call, writes } = fakeCall([item('a', 2600, { asin: 'B000OTHER1' })], { a: 12000 });
  await assert.rejects(writeListingPrice({ asin: 'B000TEST01', itemId: 'a', accountId: 'amazon-2', sellerSku: 'S-a', expectedPrice: 12000, price: 11000 }, call));
  assert.deepEqual(writes, []);
});
