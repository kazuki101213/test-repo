import { conditionKey, marketPrices } from './market.ts';
const assert = (v: unknown, m = 'assertion failed') => { if (!v) throw Error(m); };
const offer = (sub: string, price: number, extra: Record<string, unknown> = {}) =>
  ({ SubCondition: sub, ListingPrice: { Amount: price, CurrencyCode: 'JPY' }, Shipping: { Amount: 0 }, ...extra });

Deno.test('same condition lowest, overall lowest and buy box, excluding my own offer', () => {
  const used = { Offers: [
    offer('very_good', 12000, { MyOffer: true, IsBuyBoxWinner: true }),
    offer('very_good', 12500),
    offer('good', 11000, { Shipping: { Amount: 500 } }),
    offer('acceptable', 9800),
  ] };
  const fresh = { Offers: [offer('new', 15000)] };
  const m = marketPrices([used, fresh]);
  assert(m.byCondition.very_good === 12500, 'own offer must be excluded');
  assert(m.byCondition.good === 11500, 'shipping is included');
  assert(m.lowest === 9800);
  assert(m.buyBox === 12000 && m.buyBoxIsMine === true);
  assert(m.byCondition.new === 15000 && m.offerCount === 5);
});

Deno.test('buy box falls back to summary and empty payloads are safe', () => {
  const m = marketPrices([{ Offers: [], Summary: { BuyBoxPrices: [{ condition: 'Used', LandedPrice: { Amount: 8000 } }] } }, null]);
  assert(m.buyBox === 8000 && m.lowest === null && Object.keys(m.byCondition).length === 0);
});

Deno.test('condition names map to Amazon sub conditions', () => {
  assert(conditionKey('非常に良い') === 'very_good' && conditionKey('良い') === 'good' && conditionKey('ほぼ新品') === 'mint' && conditionKey('可') === 'acceptable' && conditionKey('ジャンク') === null);
});
