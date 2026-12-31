import test from 'node:test';
import assert from 'node:assert/strict';
import { followTargets, followPrice, listingItems, listingMarket, listingPrices, writeListingPrice, conditionKey } from './listing-price.js';

const item = (id, lot, over = {}) => ({ id, sku: lot + '-AAII-20261201-1000', lot_seq: lot, created_at: '2026-12-01T00:00:00Z',
  asin: 'B000TEST01', condition: '非常に良い', status: '出品中', sales_channel: 'FBA2', is_accessory: false, ...over });

function fakeCall(items, prices, { verify = true, admin = true, embed = true } = {}) {
  const writes = [], amazon = [];
  const call = async (path, options = {}) => {
    if (path === '/rest/v1/rpc/is_admin') return admin;
    if (!embed && path.includes('amazon_listing_submissions')) throw new Error('読めませんでした。');
    if (path.startsWith('/functions/')) amazon.push(JSON.parse(options.body).action);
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
  return { call, writes, amazon };
}

test('follow targets are newer same ASIN and condition only', () => {
  const a = item('a', 2600), b = item('b', 2650), c = item('c', 2700, { condition: '良い' });
  assert.deepEqual(followTargets(a, [a, b, c]).map(r => r.id), ['b']);
  assert.deepEqual(followTargets(b, [a, b, c]), []);
  assert.equal(followPrice(1000, 1), 1002);
  assert.equal(conditionKey('良い'), 'good');
});

const receipt = (over = {}) => ({ account_id: 'amazon-2', sku: '2600-AAII-20261201-1000', asin: 'B000TEST01', sales_channel: 'FBA2', state: 'verified', created_at: '2026-12-02T00:00:00Z', ...over });

test('listing items come from the app without asking Amazon', async () => {
  const { call, amazon } = fakeCall([
    item('a', 2600, { planned_price: 12000, amazon_listing_submissions: [receipt()], item_sku_aliases: [{ sku: 'OLD' }], amazon_price_updates: [] }),
    item('b', 2650, { sales_channel: 'メルカリ', planned_price: 5000 }),
    item('c', 2700, { planned_price: 13000 }),
    item('d', 2710, { planned_price: 14000, item_sku_aliases: [{ sku: 'OLD' }] }),
    item('e', 2720, { planned_price: null, sales_channel: 'FBA' }),
    item('f', 2730, { planned_price: 15000, amazon_listing_submissions: [receipt({ sku: 'UNKNOWN' })] }),
  ], {});
  const { rows } = await listingItems('B000TEST01', call);
  assert.deepEqual(rows.map(r => [r.id, r.price, r.accountId, r.sellerSku]), [
    ['a', 12000, 'amazon-2', '2600-AAII-20261201-1000'],
    ['c', 13000, 'amazon-2', '2700-AAII-20261201-1000'],
    ['d', 14000, null, null], // SKUを決められない在庫はAmazonから読むまで待つ
    ['e', null, null, null],
    ['f', 15000, null, null],
  ]);
  assert.equal(rows[0].conditionKey, 'very_good');
  assert.deepEqual(amazon, []);
});

test('a price changed a moment ago wins over the app price until it catches up', async () => {
  const updates = [{ price: 11000, created_at: '2026-12-31T00:00:00Z' }, { price: 11500, created_at: '2026-12-30T00:00:00Z' }];
  const { call } = fakeCall([item('a', 2600, { planned_price: 12000, amazon_price_updates: updates })], {});
  assert.equal((await listingItems('B000TEST01', call, Date.parse('2026-12-31T00:03:00Z'))).rows[0].price, 11000);
  assert.equal((await listingItems('B000TEST01', call, Date.parse('2026-12-31T02:00:00Z'))).rows[0].price, 12000);
});

test('non-admins get no rows, and unreadable records fall back to waiting for Amazon', async () => {
  const items = [item('a', 2600, { planned_price: 12000 })];
  assert.deepEqual((await listingItems('B000TEST01', fakeCall(items, {}, { admin: false }).call)).rows, []);
  assert.equal((await listingItems('B000TEST01', fakeCall([item('a', 2600)], {}, { embed: false }).call)).rows[0].price, null);
});

test('current Amazon prices and the market are read separately, once each', async () => {
  const { call, amazon } = fakeCall([item('a', 2600)], { a: 12000 });
  assert.deepEqual((await listingPrices(['a'], call)).rows, [{ id: 'a', price: 12000, accountId: 'amazon-2', sellerSku: 'S-a', error: null }]);
  assert.equal((await listingMarket('B000TEST01', call)).lowest, 8000);
  assert.deepEqual(amazon, ['read', 'market']);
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
