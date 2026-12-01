import { assertEquals } from 'jsr:@std/assert@1';
import { plan } from './index.ts';

const listing = (price: number, asin = 'B000TEST01', sku = 'S-1') => ({
  sku,
  summaries: [{ marketplaceId: 'A1VC38T7YXB528', asin, productType: 'PRODUCT' }],
  attributes: { purchasable_offer: [{ currency: 'JPY', audience: 'ALL', our_price: [{ schedule: [{ value_with_tax: price }] }] }] },
});
const due = { item_id: 'x', sku: 'S-1', account_id: 'amazon-2', asin: 'B000TEST01', planned_price: 31980, known_price: null };

Deno.test('Amazonの価格が販売予定金額と違えば書き換える', () => {
  assertEquals(plan(due, listing(29980)), { action: 'write', now: 29980 });
});
Deno.test('同じなら書き換えない', () => {
  assertEquals(plan(due, listing(31980)), { action: 'same', now: 31980 });
});
Deno.test('ASINやSKUが違う出品は触らない', () => {
  assertEquals(plan(due, listing(29980, 'B000OTHER1')).action, 'skip');
  assertEquals(plan(due, listing(29980, 'B000TEST01', 'S-2')).action, 'skip');
});
Deno.test('セール価格などで通常価格が一意でなければ触らない', () => {
  const l = listing(29980); (l.attributes.purchasable_offer[0].our_price[0].schedule as unknown[]).push({ value_with_tax: 25000 });
  assertEquals(plan(due, l).action, 'skip');
});
