import { assertEquals } from 'jsr:@std/assert@1';
import { amazonMarketPrice, decide, keepaFbaVeryGoodPrice, keepaLivePrice, keepaMarketPrice, keepaMinutesToMs, median, nextTarget } from './logic.ts';

const now = keepaMinutesToMs(8370000);
const daysAgo = (d: number) => 8370000 - d * 1440;
const offer = (condition: number, isPrime: boolean, lastSeenDays: number, price: number, ship = 0) =>
  ({ condition, isPrime, lastSeen: daysAgo(lastSeenDays), offerCSV: [daysAgo(200), price + 5000, 0, daysAgo(lastSeenDays + 1), price, ship] });

Deno.test('中央値（奇数・偶数）', () => {
  assertEquals(median([3, 1, 2]), 2);
  assertEquals(median([26800, 27330, 27800, 28800]), 27565);
  assertEquals(median([]), null);
});

Deno.test('Keepa：Prime・ほぼ新品/非常に良い/良い・60日以内の、最終確認が新しい5件の中央値', () => {
  const offers = [
    offer(3, true, 1, 30000), offer(2, true, 2, 31000), offer(4, true, 3, 29000, 500),
    offer(3, true, 4, 28000), offer(3, true, 5, 27000), offer(3, true, 6, 10000), // 6件目は使わない
    offer(1, true, 0, 50000), // 新品は除く
    offer(5, true, 0, 5000), // 可は除く
    offer(3, false, 0, 5000), // Primeでない出品は除く
    offer(3, true, 61, 5000), // 60日より前は除く
  ];
  const result = keepaMarketPrice(offers, now);
  assertEquals(result.prices, [30000, 31000, 29500, 28000, 27000]);
  assertEquals(result.price, 29500);
});

Deno.test('Keepa（実績あり）：FBA・非常に良い・60日以内の全部の中央値', () => {
  const fba = (condition: number, isFBA: boolean, d: number, price: number, ship = 0) => ({ ...offer(condition, true, d, price, ship), isFBA });
  const result = keepaFbaVeryGoodPrice([
    fba(3, true, 1, 20000), fba(3, true, 10, 21000), fba(3, true, 30, 19000, 300), fba(3, true, 59, 23000), // 4件とも使う
    fba(3, false, 0, 15000), // FBAでない出品は除く
    fba(4, true, 0, 15000), fba(2, true, 0, 40000), // 良い・ほぼ新品は除く
    fba(3, true, 61, 10000), // 60日より前は除く
  ], now);
  assertEquals(result.prices, [20000, 21000, 19300, 23000]);
  assertEquals(result.price, 20500);
  assertEquals(keepaFbaVeryGoodPrice([], now).price, null);
});

Deno.test('Amazon：中古「非常に良い」のFBA出品だけの最安値（送料込み）', () => {
  const r = amazonMarketPrice([
    { SubCondition: 'very_good', IsFulfilledByAmazon: true, ListingPrice: { Amount: 30000 }, Shipping: { Amount: 0 } },
    { SubCondition: 'very_good', IsFulfilledByAmazon: true, ListingPrice: { Amount: 28000 }, Shipping: { Amount: 500 } },
    { SubCondition: 'very_good', IsFulfilledByAmazon: true, ListingPrice: { Amount: 35000 } },
    { SubCondition: 'very_good', IsFulfilledByAmazon: false, ListingPrice: { Amount: 20000 } },
    { SubCondition: 'good', IsFulfilledByAmazon: true, ListingPrice: { Amount: 19000 } },
  ]);
  assertEquals(r, { price: 28500, count: 3, prices: [30000, 28500, 35000] });
  assertEquals(amazonMarketPrice(r.prices.slice(0, 2).map(a => ({ SubCondition: 'very_good', IsFulfilledByAmazon: true, ListingPrice: { Amount: a } }))).price, 28500);
  assertEquals(amazonMarketPrice([]).price, null);
});

Deno.test('10%以内なら上げ下げとも反映、超えたら反映しない', () => {
  assertEquals(decide(20000, 22000).apply, true);
  assertEquals(decide(20000, 22001).apply, false);
  assertEquals(decide(20000, 18000).apply, true);
  assertEquals(decide(20000, 17999).apply, false);
  assertEquals(decide(20000, 25000).outcome, '10%超の差（反映しない）');
  assertEquals(decide(20000, 20000).apply, false);
  assertEquals(decide(20000, null).apply, false);
});

Deno.test('仕入れ目標：決まりどおりなら計算し直し、手入力は残す', () => {
  // 仕入れ目標 ＝ 振込 − 販売価格 × 利益率（2026-11-29 ユーザー指定）
  assertEquals(nextTarget(25000, 20000, 15000, null, 27000, 22000), 16600);
  assertEquals(nextTarget(25000, 20000, 12000, null, 27000, 22000), 12000);
  assertEquals(nextTarget(25000, 20000, 12500, 30, 27000, 22000), 13900);
  // 2026-12-04 振込5万円超：低回転は20%、中・高・未設定は17%
  assertEquals(nextTarget(70000, 60000, 48100, null, 72000, 61000, '中'), 48760);
  assertEquals(nextTarget(70000, 60000, 46000, null, 72000, 61000, '低'), 46600);
  assertEquals(nextTarget(70000, 60000, 48100, null, 72000, 61000, '低'), 48100);
});

Deno.test('2026-12-02 見直し：自社を除く・7日以内・良い以上・3件以上の中央値', () => {
  const own = new Set(['OWN1', 'OWN2']);
  const o = (condition: number, isFBA: boolean, d: number, price: number, sellerId = 'X', isPrime = isFBA) =>
    ({ ...offer(condition, isPrime, d, price), isFBA, sellerId });
  // 2B-C10CW1（12/2 のAmazon出品）：FBA 良い 25900・25900・26000・26980 → 中央値 25950（ユーザーの値 25,980）
  const cw1 = keepaLivePrice([o(4, true, 1, 25900), o(4, true, 1, 25900), o(4, true, 2, 26000), o(4, true, 3, 26980),
    o(3, false, 1, 26734), o(4, false, 1, 25990)], now, own, true);
  assertEquals(cw1.price, 25950);
  // DMR-UBZ1020：FBA 25400・25500・32800 → 25500
  assertEquals(keepaLivePrice([o(4, true, 1, 25500), o(4, true, 1, 25400), o(3, true, 2, 32800)], now, own, true).price, 25500);
  // BDZ-ZW1500：FBAは自社の出品だけ → 書き換えない
  const zw1500 = keepaLivePrice([o(3, true, 1, 20980, 'OWN2'), o(3, false, 1, 19800)], now, own, true);
  assertEquals([zw1500.price, zw1500.enough, zw1500.prices], [null, false, []]);
  // BDZ-ZW550：FBA非常に良いが1件だけ（23980）→ 書き換えない（以前はこの1件を相場にしていた）
  assertEquals(keepaLivePrice([o(3, true, 1, 23980), o(4, false, 1, 18000)], now, own, true).enough, false);
  // 2件では書き換えない、8日前の出品・可・新品は入れない
  assertEquals(keepaLivePrice([o(4, true, 1, 28000), o(3, true, 1, 31980), o(3, true, 8, 20000), o(5, true, 1, 9000), o(1, true, 1, 50000)], now, own, true).enough, false);
  // 実績無しはPrime（自社出荷のPrimeも入る）
  assertEquals(keepaLivePrice([o(3, false, 1, 10000, 'A', true), o(3, false, 1, 11000, 'B', true), o(2, true, 1, 12000)], now, own, false).price, 11000);
});
