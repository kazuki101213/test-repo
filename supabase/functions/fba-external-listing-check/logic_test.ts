import { accountForFba, externalFbaListingFound } from './logic.ts';
const assert = (v: unknown) => { if (!v) throw new Error('assertion failed'); };
Deno.test('external FBA listing is found only for the same Japan SKU, ASIN and Amazon fulfillment without errors', () => {
  const item = { id: 'i', sku: '2600-BDZ', asin: 'B000TEST01', sales_channel: 'FBA2', status: '商品登録前' };
  const listing = (o: Record<string, unknown> = {}) => ({ sku: '2600-BDZ', summaries: [{ marketplaceId: 'A1VC38T7YXB528', asin: 'B000TEST01' }], attributes: { fulfillment_availability: [{ fulfillment_channel_code: 'AMAZON_JP' }] }, issues: [], ...o });
  assert(externalFbaListingFound(listing(), item));
  assert(!externalFbaListingFound(null, item));
  assert(!externalFbaListingFound(listing({ sku: '2600-OTHER' }), item));
  assert(!externalFbaListingFound(listing({ summaries: [{ marketplaceId: 'A1VC38T7YXB528', asin: 'B000OTHER1' }] }), item));
  assert(!externalFbaListingFound(listing({ summaries: [{ marketplaceId: 'ATVPDKIKX0DER', asin: 'B000TEST01' }] }), item));
  assert(!externalFbaListingFound(listing({ attributes: { fulfillment_availability: [{ fulfillment_channel_code: 'DEFAULT' }] } }), item));
  assert(externalFbaListingFound(listing({ attributes: {}, fulfillmentAvailability: [{ fulfillmentChannelCode: 'AMAZON_JP' }] }), item));
  assert(!externalFbaListingFound(listing({ issues: [{ severity: 'ERROR', code: '8541' }] }), item));
  assert(externalFbaListingFound(listing({ issues: [{ severity: 'WARNING', code: '1' }] }), item));
});
Deno.test('only FBA channels map to an Amazon account', () => {
  assert(accountForFba('FBA') === 'amazon-1' && accountForFba('FBA1') === 'amazon-1' && accountForFba('FBA2') === 'amazon-2');
  assert(accountForFba('自己発送') === null && accountForFba(null) === null);
});
