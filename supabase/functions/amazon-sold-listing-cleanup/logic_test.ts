import { blockReason, cleanupBatch, marketplace, type Candidate, type CleanupApi } from './logic.ts';
const assert = (v: unknown, m = 'assertion failed') => { if (!v) throw Error(m); };
const row: Candidate = { item_id: 'i1', sku: '2468-EEMM-20261106-1319', asin: 'B07NPV21ZF', sold_on: '2026-11-13', fulfillment: 'fba' };
const listing = (o: any = {}) => ({ sku: row.sku, summaries: [{ marketplaceId: marketplace, asin: row.asin, status: ['DISCOVERABLE'], ...o }],
  fulfillmentAvailability: [{ fulfillmentChannelCode: 'AMAZON_JP' }] });
const stock = (total = 0, details: any = { reservedQuantity: { totalReservedQuantity: 0 } }) => [{ sellerSku: row.sku, totalQuantity: total, inventoryDetails: details }];

function setup(o: { listing?: any; stock?: any; allow?: boolean; answer?: any; timeout?: boolean; lag?: boolean } = {}) {
  let gone = o.listing === null, removes = 0;
  const records: string[] = [];
  const api: CleanupApi = {
    get: async () => gone ? null : (o.listing ?? listing()),
    inventory: async () => o.stock ?? stock(),
    remove: async () => { removes++; if (o.timeout) throw Error('timeout'); if (o.answer) return o.answer; gone = !o.lag; return { status: 'ACCEPTED', issues: [] }; },
  };
  return { deps: { api, record: async (_: Candidate, state: string) => { records.push(state); return o.allow ?? true; } }, records, get removes() { return removes; } };
}
const live = { dryRun: false, maxDeletes: 40 };

Deno.test('在庫0・購入不可・同じASINなら消して、消えたのを確かめる', async () => {
  const s = setup(); const r = await cleanupBatch([row], s.deps, live);
  assert(s.removes === 1 && r.counts.deleted === 1 && s.records.join() === 'requested,deleted', JSON.stringify(r));
});
Deno.test('試し（dryRun）では削除も記録もしない', async () => {
  const s = setup(); const r = await cleanupBatch([row], s.deps, { dryRun: true, maxDeletes: 40 });
  assert(s.removes === 0 && !s.records.length && r.counts['would-delete'] === 1);
});
Deno.test('在庫・購入可能・ASIN違い・確認できないものは消さない', async () => {
  const cases: any[] = [
    { stock: stock(1) }, { stock: stock(0, { reservedQuantity: { pendingCustomerOrderQuantity: 1 } }) },
    { stock: stock(0, { unfulfillableQuantity: { totalUnfulfillableQuantity: 1 } }) }, { stock: [] }, { stock: [{ sellerSku: row.sku }] },
    { listing: listing({ status: ['BUYABLE', 'DISCOVERABLE'] }) }, { listing: listing({ asin: 'B000000000' }) }, { listing: listing({ status: undefined }) },
    { listing: { ...listing(), summaries: [] } }, { listing: { ...listing(), sku: 'other' } },
    { listing: { ...listing(), fulfillmentAvailability: [{ fulfillmentChannelCode: 'DEFAULT', quantity: 1 }] } },
  ];
  for (const c of cases) {
    const s = setup(c); const r = await cleanupBatch([row], s.deps, live);
    assert(s.removes === 0 && r.counts.skipped === 1 && s.records.join() === 'skipped', JSON.stringify(c));
  }
});
Deno.test('自己発送は、FBAの在庫の行が無くても在庫0なら対象', () => {
  const self = { ...listing(), fulfillmentAvailability: [{ fulfillmentChannelCode: 'DEFAULT', quantity: 0 }] };
  assert(blockReason({ ...row, fulfillment: 'self' }, self, []) === null);
  assert(blockReason(row, self, []) !== null);
});
Deno.test('スイッチが切れた・対象から外れたら送らない', async () => {
  const s = setup({ allow: false }); const r = await cleanupBatch([row], s.deps, live);
  assert(s.removes === 0 && r.counts.refused === 1);
});
Deno.test('もう無い出品は「無い」と記録するだけ', async () => {
  const s = setup({ listing: null }); const r = await cleanupBatch([row], s.deps, live);
  assert(s.removes === 0 && r.counts.absent === 1 && s.records.join() === 'absent');
});
Deno.test('反映待ち・通信の失敗は requested のまま残し、断られたら skipped', async () => {
  const lag = setup({ lag: true }); assert((await cleanupBatch([row], lag.deps, live)).counts.requested === 1 && lag.records.join() === 'requested');
  const lost = setup({ timeout: true }); assert((await cleanupBatch([row], lost.deps, live)).counts.error === 1 && lost.records.join() === 'requested');
  const no = setup({ answer: { status: 'INVALID', issues: [{ severity: 'ERROR', message: 'x' }] } });
  assert((await cleanupBatch([row], no.deps, live)).counts.error === 1 && no.records.join() === 'requested,skipped');
});
Deno.test('1回の上限と、時間切れ・続けて3件の失敗で止まる', async () => {
  const rows = Array.from({ length: 5 }, () => row);
  const cap = setup({ lag: true }); await cleanupBatch(rows, cap.deps, { dryRun: false, maxDeletes: 2 }); assert(cap.removes === 2);
  const time = setup(); assert((await cleanupBatch(rows, { ...time.deps, hasTime: () => false }, live)).checked === 0);
  const lost = setup({ timeout: true }); await cleanupBatch(rows, lost.deps, live); assert(lost.removes === 3);
});
