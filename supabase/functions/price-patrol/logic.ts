// 価格巡回の決まり（2026-11-29 ユーザー指定）。外部と通信しない部分だけをここに置く。

// 2026-12-01 ユーザー指定：25%から10%に変更。
export const MAX_GAP = 0.10;
const KEEPA_EPOCH_MINUTES = 21564000;
export const keepaMinutesToMs = (minutes: number) => (minutes + KEEPA_EPOCH_MINUTES) * 60000;

export type KeepaOffer = {
  condition?: number; isPrime?: boolean; isFBA?: boolean; lastSeen?: number; offerCSV?: number[]; sellerId?: string;
};

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b), n = s.length;
  return n % 2 ? s[(n - 1) / 2] : Math.round((s[n / 2 - 1] + s[n / 2]) / 2);
}

/** 出品の最後の値段（本体＋送料）。値段が出ていない記録（-1）は飛ばす。 */
export function lastOfferPrice(csv: number[] | undefined): number | null {
  const c = csv ?? [];
  for (let i = c.length - 3; i >= 0; i -= 3) if (c[i + 1] > 0) return c[i + 1] + Math.max(0, c[i + 2]);
  return null;
}

/** 実績無し：Prime・ほぼ新品(2)/非常に良い(3)/良い(4)・最終確認60日以内の、最終確認が新しい5件の中央値 */
export function keepaMarketPrice(offers: KeepaOffer[], nowMs: number) {
  const from = nowMs - 60 * 86400000;
  const picked = offers
    .filter(o => o.isPrime && [2, 3, 4].includes(o.condition ?? 0) && o.lastSeen && keepaMinutesToMs(o.lastSeen) >= from)
    .map(o => ({ lastSeen: o.lastSeen!, price: lastOfferPrice(o.offerCSV) }))
    .filter((o): o is { lastSeen: number; price: number } => o.price !== null)
    .sort((a, b) => b.lastSeen - a.lastSeen)
    .slice(0, 5);
  return { price: median(picked.map(o => o.price)), prices: picked.map(o => o.price) };
}

/** 実績あり（2026-12-01 ユーザー指定でAmazon APIの最安値から変更）：Keepaのオファーのうち、FBA・非常に良い(3)・最終確認60日以内の全部の中央値 */
export function keepaFbaVeryGoodPrice(offers: KeepaOffer[], nowMs: number) {
  const from = nowMs - 60 * 86400000;
  const prices = offers
    .filter(o => o.isFBA === true && o.condition === 3 && o.lastSeen && keepaMinutesToMs(o.lastSeen) >= from)
    .sort((a, b) => b.lastSeen! - a.lastSeen!)
    .map(o => lastOfferPrice(o.offerCSV))
    .filter((p): p is number => p !== null);
  return { price: median(prices), prices };
}

// 2026-12-19 ユーザー指示：「実績ベースで」「自分たちの出品を除かないで。自分たちの出品が一番正しい」。
//   2026-12-02 の「7日以内に出ている出品の中央値」は、まだ売れていない言い値を相場にしていたためやめた。
//   ・Amazonから消えた出品（＝売れた出品）の、最後の値段だけを使う。今も出ている出品は使わない
//   ・取り寄せると今の出品は最終確認が今日になるので、最終確認から2日以上たった出品を「消えた」とみなす
//   ・ほぼ新品／非常に良い／良い（12/25から実績のあり・なしとも Prime）。自分たちの出品も入れる
//   ・3件以上あるときだけ。2件以下は書き換えない
// 2026-12-25 ユーザー指示（BDZ-ZW550 が取り下げらしい9,904円などに引っぱられて14,740円になったため）：
//   ・90日→60日
//   ・売れた値段のいちばん高い1件と低い1件を外してから中央値
//   ・（今出ている「非常に良い」の最安値と比べて高いほうを選ぶ決まりは、同じ日に「4番はなしで」でやめた。下を参照）
//   ・今の商品リストの値段との差が10%以内なら反映（decide、今までどおり）
// 2026-12-25 ユーザー指示「どっちもプライムにして」：売れた値段・今の最安値とも、実績のあり・なしに関係なく Prime の出品（FBA と Prime の自己発送）で見る。
//   差を確かめるため、FBAだけ・全部（Primeでない自己発送も入れる）でも同じ計算をして記録する（反映には使わない）。
// 2026-12-25 ユーザー指示「4番はなしで」：今の「非常に良い」の最安値と比べて高いほうを選ぶのはやめる。
//   相場は売れた値段（上下1件ずつ外した中央値）だけ。今の最安値は記録として残すだけで、相場には使わない。
export const SOLD_DAYS = 60;
export const GONE_DAYS = 2;
export const MIN_SOLD = 3;
export type OfferScope = 'prime' | 'fba' | 'all';
// Prime は Keepa の isPrime に加えて FBA も入れる（Keepa は FBA でも isPrime が付かないことがある：Codex検証の指摘）
const inScope = (o: KeepaOffer, scope: OfferScope) => scope === 'all' ? true : scope === 'fba' ? o.isFBA === true : (o.isPrime === true || o.isFBA === true);
export function keepaSoldPrice(offers: KeepaOffer[], nowMs: number, scope: OfferScope = 'prime') {
  const oldest = nowMs - SOLD_DAYS * 86400000, newest = nowMs - GONE_DAYS * 86400000;
  const prices = offers
    .filter(o => inScope(o, scope) && [2, 3, 4].includes(o.condition ?? 0)
      && o.lastSeen && keepaMinutesToMs(o.lastSeen) >= oldest && keepaMinutesToMs(o.lastSeen) <= newest)
    .map(o => lastOfferPrice(o.offerCSV))
    .filter((p): p is number => p !== null)
    .sort((a, b) => a - b);
  const enough = prices.length >= MIN_SOLD;
  const trimmed = enough ? prices.slice(1, -1) : [];
  return { price: enough ? median(trimmed) : null, prices, trimmed, enough };
}

/** 今出ている（最終確認が2日以内の）「非常に良い」の最安値。自分たちの出品も入れる。 */
export function keepaLiveLowest(offers: KeepaOffer[], nowMs: number, scope: OfferScope = 'prime') {
  const newest = nowMs - GONE_DAYS * 86400000;
  const prices = offers
    .filter(o => inScope(o, scope) && o.condition === 3 && o.lastSeen && keepaMinutesToMs(o.lastSeen) > newest)
    .map(o => lastOfferPrice(o.offerCSV))
    .filter((p): p is number => p !== null);
  return prices.length ? Math.min(...prices) : null;
}

/** 巡回の相場：売れた値段（上下1件ずつ外した中央値）だけ。売れた実績が3件未満なら null（書き換えない）。今の最安値は記録用で相場には使わない。 */
export function keepaPatrolPrice(offers: KeepaOffer[], nowMs: number, scope: OfferScope = 'prime') {
  const soldResult = keepaSoldPrice(offers, nowMs, scope);
  const liveLowest = keepaLiveLowest(offers, nowMs, scope);
  const price = soldResult.price;
  return { ...soldResult, soldMedian: soldResult.price, liveLowest, price };
}

// 2026-12-25 ユーザー指示「売れた実績があるものは、自分で販売した過去の履歴60日間の中央値と3で出た数字の高い方」：
//   自分たちがAmazon（FBA・自己発送）で60日以内に売った値段の中央値（上下は外さない）と、Keepaの売れた値段の中央値（上下1件ずつ外した）の高いほう。
//   自分たちの売上が60日以内に無ければKeepaの中央値だけ。Keepaの売れた実績が3件未満なら今までどおり書き換えない。
export const OWN_SALE_CHANNELS = ['FBA', 'FBA1', 'FBA2', '自己発送', '自己発送1', '自己発送2'];
export function ownSoldMedian(prices: number[]) {
  const ok = prices.filter(p => Number.isFinite(p) && p > 0);
  return ok.length ? median(ok) : null;
}
export function withOwnSales(keepaPrice: number | null, ownMedian: number | null) {
  return keepaPrice === null ? null : Math.max(keepaPrice, ownMedian ?? 0);
}

/** 比べるための記録：FBAだけ・全部で計算した値（反映には使わない） */
export function keepaScopeCompare(offers: KeepaOffer[], nowMs: number) {
  const pick = (scope: OfferScope) => { const r = keepaPatrolPrice(offers, nowMs, scope); return { price: r.price, soldMedian: r.soldMedian, liveLowest: r.liveLowest, sold: r.prices.length }; };
  return { fba: pick('fba'), all: pick('all') };
}

export type AmazonOffer = {
  SubCondition?: string; IsFulfilledByAmazon?: boolean;
  ListingPrice?: { Amount?: number }; Shipping?: { Amount?: number };
};

/** 実績あり：今出ている中古「非常に良い」のFBA出品の最安値（本体＋送料）。2026-11-30 中央値から最安値に戻した（ユーザー指定）。Keepaは中央値のまま */
export function amazonMarketPrice(offers: AmazonOffer[]) {
  const prices = offers
    .filter(o => o.SubCondition === 'very_good' && o.IsFulfilledByAmazon === true && typeof o.ListingPrice?.Amount === 'number')
    .map(o => Math.round(o.ListingPrice!.Amount! + (o.Shipping?.Amount ?? 0)));
  return { price: prices.length ? Math.min(...prices) : null, count: prices.length, prices };
}

/** 今の価格と比べて反映するか。差が10%以内なら上げ下げとも反映、超えたら反映しない。
 *  gapFree：2026-12-19 ユーザー指示「今回の一回りだけ10%の制限を外して」の印がある商品（app.price_patrol_gap_free）は、差が大きくても反映する。 */
export function decide(current: number, market: number | null, gapFree = false) {
  if (market === null) return { apply: false, outcome: '相場なし' } as const;
  if (market === current) return { apply: false, outcome: '同じ価格' } as const;
  const gap = Math.abs(market - current) / current;
  if (gap > MAX_GAP && !gapFree) return { apply: false, outcome: '10%超の差（反映しない）', gap } as const;
  return { apply: true, outcome: market > current ? '値上げ' : '値下げ', gap } as const;
}

/** 管理アプリ・拡張機能と同じ決まり：仕入れ目標金額 ＝ 振込想定金額 － 販売想定金額 × 利益率%（利益率は販売価格（販売想定金額）に対する割合（2026-11-29 ユーザー指定）。）。
 *  利益率が入っていればそれ、空欄なら 23%（振込1万円以下）／20%（5万円以下）／5万円超は低回転20%・それ以外17%（低回転は2026-12-04 ユーザー指定）。 */
export function targetCostFor(price: number, payout: number, profitRate: number | null, turnover: string | null = null): number {
  const rate = profitRate ?? (payout <= 10000 ? 23 : payout <= 50000 ? 20 : turnover === '低' ? 20 : 17);
  return Math.max(0, payout - Math.round(price * rate / 100));
}

/** 仕入れ目標金額：今の値が決まりどおり（1円の差まで）なら新しい振込から計算し直し、手で入れた値は残す（毎日の照合と同じ）。 */
export function nextTarget(oldPrice: number, oldPayout: number | null, oldTarget: number | null, profitRate: number | null, newPrice: number, newPayout: number, turnover: string | null = null) {
  const ruleTarget = oldPayout === null ? null : targetCostFor(oldPrice, oldPayout, profitRate, turnover);
  const manual = oldTarget !== null && ruleTarget !== null && Math.abs(oldTarget - ruleTarget) > 1;
  return manual ? oldTarget : targetCostFor(newPrice, newPayout, profitRate, turnover);
}
