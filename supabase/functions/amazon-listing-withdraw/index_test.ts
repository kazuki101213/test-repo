import { withdrawListing, type WithdrawApi } from './index.ts';
const assert = (v: unknown, m = 'assertion failed') => { if (!v) throw Error(m); };
const id = '11111111-1111-4111-8111-111111111111', rid = '22222222-2222-4222-8222-222222222222', sku = '2555-AAMM-20261129-1285';
function setup(o: { status?: string; buyable?: boolean; qty?: number; inbound?: boolean; seller?: string; state?: string; absent?: boolean; noSummary?: boolean; reject?: boolean; timeout?: boolean } = {}) {
  const item = { id, sku, status: o.status ?? '商品登録前', sales_channel: 'FBA2', is_accessory: false };
  const r: any = { request_id: rid, item_id: id, sku, asin: 'B0717BL97R', state: o.state ?? 'accepted', account_id: 'amazon-2', seller_id: 'S2', note: 'orig' };
  let deletes = 0, updates: any[] = [];
  const db: any = { from(t: string) { let upd: any; const q: any = {
    select() { return q; }, eq() { return q; }, limit() { return Promise.resolve({ data: t === 'fba_inbound_items' && o.inbound ? [{ item_id: id }] : [] }); },
    update(v: any) { upd = v; return q; },
    single: async () => ({ data: item }),
    maybeSingle: async () => { if (upd) { updates.push(upd); Object.assign(r, upd); return { data: { request_id: rid } }; } return { data: { ...r } }; },
    then(resolve: any) { if (upd) { updates.push(upd); Object.assign(r, upd); upd = undefined; } return Promise.resolve({ data: null, error: null }).then(resolve); },
  }; return q; } };
  let gone = !!o.absent;
  const api: WithdrawApi = { sellerId: o.seller ?? 'S2',
    get: async () => gone ? null : { summaries: o.noSummary ? [] : [{ marketplaceId: 'A1VC38T7YXB528', asin: 'B0717BL97R', status: o.buyable ? ['BUYABLE'] : ['DISCOVERABLE'] }] },
    fbaQuantity: async () => o.qty ?? 0,
    remove: async () => { deletes++; if (o.timeout) throw Error('timeout'); if (o.reject) return { status: 'INVALID', issues: [{ severity: 'ERROR' }] }; gone = true; return { status: 'ACCEPTED', issues: [] }; } };
  return { db, api, r, get deletes() { return deletes; }, updates };
}
const input = { action: 'withdraw-listing', itemId: id, requestId: rid, expectedSku: sku, reason: '付属品違い' };
Deno.test('withdraw deletes the Amazon listing and cancels the receipt', async () => {
  const s = setup(); const res: any = await withdrawListing(s.db, input, async () => s.api);
  assert(res.withdrawn && res.noteSaved && res.amazonDeleted === 'confirmed' && s.deletes === 1 && s.r.state === 'failed' && s.r.note.includes('確認済み') && s.r.note.includes('付属品違い'));
});
Deno.test('withdraw refuses unsafe states without deleting', async () => {
  for (const o of [{ buyable: true }, { qty: 1 }, { qty: 1, absent: true }, { noSummary: true }, { inbound: true }, { seller: 'S1' }, { status: '出品中' }, { state: 'failed' }]) {
    const s = setup(o); let failed = false;
    try { await withdrawListing(s.db, input, async () => s.api); } catch { failed = true; }
    assert(failed && s.deletes === 0 && s.updates.length === 0, JSON.stringify(o));
  }
  const s = setup(); let failed = false;
  try { await withdrawListing(s.db, { ...input, expectedSku: 'other' }, async () => s.api); } catch { failed = true; }
  assert(failed && s.deletes === 0, 'sku mismatch');
});
Deno.test('withdraw only cancels the receipt when Amazon already has no listing', async () => {
  const s = setup({ absent: true }); const res: any = await withdrawListing(s.db, input, async () => s.api);
  assert(res.amazonDeleted === 'already-absent' && s.deletes === 0 && s.r.state === 'failed');
});
Deno.test('withdraw restores the receipt when Amazon rejects the delete', async () => {
  const s = setup({ reject: true }); let failed = false;
  try { await withdrawListing(s.db, input, async () => s.api); } catch { failed = true; }
  assert(failed && s.deletes === 1 && s.r.state === 'accepted' && s.r.note === 'orig', JSON.stringify(s.r));
});
Deno.test('withdraw keeps the receipt cancelling when the delete result is unknown', async () => {
  const s = setup({ timeout: true });
  const res: any = await withdrawListing(s.db, input, async () => s.api);
  assert(res.withdrawn === false && res.amazonDeleted === 'unknown' && res.noteSaved && s.r.state === 'failed' && s.r.note.includes('確認できず'), JSON.stringify(s.r));
});
