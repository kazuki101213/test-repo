import { followPrice, followSerial, followTargets, todayStartJst, updateMessage, type FollowCandidate } from '../src/amazonPriceFollow.ts';

function equal(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(JSON.stringify({ actual, expected }));
}
const row = (id: string, lot: number, over: Partial<FollowCandidate> = {}): FollowCandidate => ({
  id, sku: `${lot}-AAMM-20261201-1000`, lot_seq: lot, created_at: `2026-12-0${lot % 9 + 1}T00:00:00Z`,
  asin: 'B000TEST01', condition: '非常に良い', status: '出品中', sales_channel: 'FBA2', is_accessory: false, ...over,
});

Deno.test('older listing price is followed by newer same ASIN and condition at +1 yen', () => {
  const old = row('a', 2600), newer = row('b', 2650);
  equal(followTargets(old, [old, newer]).map(r => r.id), ['b']);
  equal(followPrice(10000, 0), 10001);
});

Deno.test('revising the newer one does not change the older one', () => {
  const old = row('a', 2600), newer = row('b', 2650);
  equal(followTargets(newer, [old, newer]), []);
});

Deno.test('three listings get +1 and +2 in age order', () => {
  const a = row('a', 2600), b = row('b', 2700), c = row('c', 2650);
  equal(followTargets(a, [c, b, a]).map(r => r.id), ['c', 'b']);
  equal([0, 1].map(i => followPrice(5000, i)), [5001, 5002]);
});

Deno.test('different condition, status, channel, accessory or empty ASIN are not followed', () => {
  const a = row('a', 2600);
  const others = [
    row('c1', 2601, { condition: '良い' }),
    row('c2', 2602, { status: '商品登録前' }),
    row('c3', 2603, { sales_channel: 'ヤフオク' }),
    row('c4', 2604, { is_accessory: true }),
    row('c5', 2605, { asin: 'B000OTHER1' }),
  ];
  equal(followTargets(a, [a, ...others]), []);
  equal(followTargets(row('x', 1, { asin: ' ' }), [row('y', 2, { asin: ' ' })]), []);
  equal(followTargets(row('x', 1, { condition: null }), [row('y', 2, { condition: null })]), []);
});

Deno.test('same serial falls back to registration time', () => {
  const a = row('a', 2253, { created_at: '2026-09-01T00:00:00Z' }), b = row('b', 2253, { created_at: '2026-11-01T00:00:00Z' });
  equal(followTargets(a, [a, b]).map(r => r.id), ['b']);
  equal(followTargets(b, [a, b]), []);
});

Deno.test('serial label is the SKU head', () => {
  equal(followSerial('2650-AALL-20261215-3700'), '2650');
  equal(followSerial('2253b-AAII-20260927-1710'), '2253b');
});

Deno.test('今日の始まり（日本時間）と反映の表示', () => {
  equal(todayStartJst(Date.parse('2026-12-21T14:59:00Z')), '2026-12-21T00:00:00+09:00');
  equal(todayStartJst(Date.parse('2026-12-21T15:00:00Z')), '2026-12-22T00:00:00+09:00');
  equal(updateMessage({ price: 39780, verified: true, source: 'extension', created_at: '2026-12-21T06:30:00Z' }), '価格を反映しました（拡張機能 15:30・39,780円）');
  equal(updateMessage({ price: 1200, verified: false, source: 'app', created_at: '2026-12-21T00:05:00Z' }), 'Amazonが価格の変更を受け付けました（アプリ 09:05・1,200円）');
});
