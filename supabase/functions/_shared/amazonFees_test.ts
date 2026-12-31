import assert from 'node:assert/strict';
import { payoutFromFees, quotePayout } from './amazonFees.ts';
import { estimatePayout } from '../amazon-catalog-estimate/index.ts';

const fee = (Amount: number, Status = 'Success', CurrencyCode = 'JPY') =>
  ({ payload: { FeesEstimateResult: { Status, FeesEstimate: { TotalFeesEstimate: { Amount, CurrencyCode } } } } });
const noWait = () => Promise.resolve();

Deno.test('商品リストの見積もりと同じ式（売値−手数料−500円）', () => {
  for (const body of [fee(2919), fee(2919.4), fee(99999), fee(-1), fee(100, 'ClientError'), fee(100, 'Success', 'USD'), {}]) {
    assert.equal(payoutFromFees(26800, body), estimatePayout(26800, body));
  }
  assert.equal(payoutFromFees(26800, fee(2919)), 23381);
  assert.equal(payoutFromFees(26800, null), null);
});

Deno.test('SKUで取れなければASINで取り直し、売れた値段と出荷方法を送る', async () => {
  const calls: { url: string; body: any }[] = [];
  const send = ((url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)).FeesEstimateRequest });
    return Promise.resolve(Response.json(url.includes('/listings/') ? fee(0, 'ClientError') : fee(2919)));
  }) as unknown as typeof fetch;
  assert.equal(await quotePayout('t', { asin: 'B08CQNN35N', sku: '2495-A B', price: 26800, fba: false }, send, noWait), 23381);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].url.includes('/listings/2495-A%20B/'));
  assert.equal(calls[1].body.PriceToEstimateFees.ListingPrice.Amount, 26800);
  assert.equal(calls[1].body.IsAmazonFulfilled, false);
});

Deno.test('429は1回だけ待ち直し、取れなければnull（例外を出さない）', async () => {
  let n = 0;
  const busyOnce = (() => Promise.resolve(++n === 1 ? new Response('', { status: 429 }) : Response.json(fee(1000)))) as unknown as typeof fetch;
  assert.equal(await quotePayout('t', { asin: 'B08CQNN35N', price: 10000, fba: true }, busyOnce, noWait), 8500);
  const down = (() => Promise.reject(new Error('down'))) as unknown as typeof fetch;
  assert.equal(await quotePayout('t', { asin: 'B08CQNN35N', sku: 'x', price: 10000, fba: true }, down, noWait), null);
});
