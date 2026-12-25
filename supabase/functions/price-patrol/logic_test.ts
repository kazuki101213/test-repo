import { assertEquals } from 'jsr:@std/assert@1';
import { amazonMarketPrice, decide, keepaFbaVeryGoodPrice, keepaMarketPrice, keepaMinutesToMs, keepaLiveLowest, keepaPatrolPrice, keepaScopeCompare, keepaSoldPrice, median, nextTarget, ownSoldMedian, withOwnSales } from './logic.ts';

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

Deno.test('一回りだけ：印のある商品は10%を超えても上げ下げとも反映する', () => {
  assertEquals(decide(85800, 68000, true), { apply: true, outcome: '値下げ', gap: 17800 / 85800 });
  assertEquals(decide(59800, 90690, true).outcome, '値上げ');
  assertEquals(decide(20000, 20000, true).apply, false);
  assertEquals(decide(20000, null, true).apply, false);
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

Deno.test('2026-12-25 60日以内に消えた（売れた）出品・上下1件ずつ外した中央値・自社も入れる・3件以上', () => {
  const o = (condition: number, isFBA: boolean, d: number, price: number, sellerId = 'X', isPrime = isFBA) =>
    ({ ...offer(condition, isPrime, d, price), isFBA, sellerId });
  // 自社が 20,980 円で3台売れた → 上下を外して残る1件 20,980。今出ている 20,000・24,800・26,000 は売れた値段に使わない
  const zw1500 = keepaSoldPrice([o(3, true, 14, 20980, 'OWN2'), o(3, true, 15, 20980, 'OWN2'), o(3, true, 23, 20980, 'OWN2'),
    o(3, true, 0, 20000), o(3, true, 0, 24800), o(4, true, 1, 26000)], now, 'fba');
  assertEquals([zw1500.price, zw1500.prices, zw1500.trimmed], [20980, [20980, 20980, 20980], [20980]]);
  // 売れた実績が2件では書き換えない。61日前・可・新品・FBAでない出品は入れない
  const few = keepaSoldPrice([o(3, true, 10, 20000), o(2, true, 59, 21000), o(3, true, 61, 1), o(5, true, 10, 1), o(1, true, 10, 1), o(3, false, 10, 1)], now, 'fba');
  assertEquals([few.price, few.enough, few.prices], [null, false, [20000, 21000]]);
  // 実績無しはPrime（自社出荷のPrimeも入る）。3件 → 真ん中の1件
  assertEquals(keepaSoldPrice([o(3, false, 5, 10000, 'A', true), o(3, false, 6, 11000, 'B', true), o(2, true, 7, 12000)], now, 'prime').price, 11000);
  // BDZ-ZW550 の形：安い9,904と高い19,770を外してから中央値
  const zw550 = keepaSoldPrice([9904, 10980, 13540, 13980, 14500, 14980, 18000, 18430, 19480, 19770].map((p, i) => o(3, true, 3 + i, p)), now, 'fba');
  assertEquals([zw550.trimmed.length, zw550.price], [8, 14740]);
});

Deno.test('2026-12-25 今の「非常に良い」の最安値は記録だけで、相場は売れた値段の中央値', () => {
  const o = (condition: number, isFBA: boolean, d: number, price: number, isPrime = isFBA) =>
    ({ ...offer(condition, isPrime, d, price), isFBA });
  const sold = [o(3, true, 5, 14000), o(3, true, 6, 15000), o(3, true, 7, 16000), o(3, true, 8, 17000)]; // 中央値（外した後）15,500
  // 今のFBA非常に良い：17,980・19,000 → 最安17,980。良い・FBAでない・2日より前は使わない
  const live = [o(3, true, 0, 19000), o(3, true, 1, 17980), o(4, true, 0, 9000), o(3, false, 0, 9000), o(3, true, 3, 9000)];
  assertEquals(keepaLiveLowest([...sold, ...live], now, 'fba'), 17980);
  const r = keepaPatrolPrice([...sold, ...live], now, 'fba');
  // 3日前に消えた9,000は売れた側に入り、いちばん安い1件として外れる → 14,000・15,000・16,000 の中央値 15,000
  assertEquals([r.soldMedian, r.liveLowest, r.price], [15000, 17980, 15000]); // 今の最安値のほうが高くても売れた値段の中央値
  // 今の最安値のほうが安くても売れた値段の中央値
  assertEquals(keepaPatrolPrice([...sold, o(3, true, 0, 12000)], now, 'fba').price, 15500);
  // 今の出品が無ければ売れた値段の中央値。売れた実績が3件未満なら今の出品があっても書き換えない
  assertEquals(keepaPatrolPrice(sold, now, 'fba').price, 15500);
  assertEquals(keepaPatrolPrice([o(3, true, 5, 14000), o(3, true, 0, 30000)], now, 'fba').price, null);
  // 実績無しはPrime
  assertEquals(keepaLiveLowest([o(3, false, 0, 8000, true), o(3, false, 0, 7000, false)], now, 'prime'), 8000);
});

Deno.test('2026-12-25 どちらもPrime：FBAもPrimeの自己発送も入れ、Primeでない自己発送は入れない。FBAだけ・全部は記録用', () => {
  const o = (isFBA: boolean, isPrime: boolean, d: number, price: number) => ({ ...offer(3, isPrime, d, price), isFBA });
  const offers = [
    o(true, true, 5, 15000), o(false, true, 6, 16000), o(true, true, 7, 17000), o(false, true, 8, 18000), // 売れた：FBA2件・Prime自己発送2件
    o(false, false, 9, 8000), o(false, false, 10, 9000), // 売れた：Primeでない自己発送
    o(true, true, 0, 19000), o(false, true, 1, 17500), o(false, false, 0, 12000), // 今の出品
  ];
  const prime = keepaPatrolPrice(offers, now); // 既定は Prime
  assertEquals([prime.prices, prime.soldMedian, prime.liveLowest, prime.price], [[15000, 16000, 17000, 18000], 16500, 17500, 16500]);
  const cmp = keepaScopeCompare(offers, now);
  assertEquals(cmp.fba, { price: null, soldMedian: null, liveLowest: 19000, sold: 2 }); // FBAだけでは売れた実績2件
  assertEquals(cmp.all, { price: 15500, soldMedian: 15500, liveLowest: 12000, sold: 6 }); // 8000〜18000の上下を外して 9000,15000,16000,17000 → 15500
  // FBAなのに Keepa で isPrime が付いていない出品も Prime に入れる
  assertEquals(keepaLiveLowest([o(true, false, 0, 13000), o(false, true, 0, 14000)], now), 13000);
});

Deno.test('2026-12-25 売れた実績があるものは自分たちの60日の売値の中央値とKeepaの中央値の高いほう', () => {
  // BDZ-ZW550：自分たちのAmazonの売値 14,980×3・16,980 → 中央値14,980
  const own = ownSoldMedian([14980, 14980, 14980, 16980]);
  assertEquals(own, 14980);
  assertEquals(withOwnSales(14740, own), 14980); // 自分の売値のほうが高い
  assertEquals(withOwnSales(18000, own), 18000); // Keepaのほうが高い
  assertEquals(withOwnSales(15000, null), 15000); // 60日以内に自分の売上が無い
  assertEquals(withOwnSales(null, own), null); // Keepaの売れた実績3件未満なら書き換えない
  assertEquals(ownSoldMedian([]), null);
  assertEquals(ownSoldMedian([0, 12000, 14000]), 13000); // 0円は使わない
});
