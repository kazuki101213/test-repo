// 2026-12-21 ユーザー指示：拡張機能の価格の入力欄の横に「同じコンディションの最安値」「全体の最安値」「カートの価格」を
// ボタンで出す。SP-APIの価格API（getItemOffers）の結果から、この3つを出す。読むだけ。
// 価格は送料込み（FBAは送料0円）。自分の出品（MyOffer）は最安値から外す（自分の価格に合わせても意味がないため）。
type Obj = Record<string, any>;

const CONDITIONS: Record<string, string> = {
  '新品': 'new', 'ほぼ新品': 'mint', '非常に良い': 'very_good', '良い': 'good', '可': 'acceptable',
};
const LABELS: Record<string, string> = {
  new: '新品', mint: 'ほぼ新品', very_good: '非常に良い', good: '良い', acceptable: '可',
};

export function conditionKey(condition: string | null | undefined): string | null {
  return CONDITIONS[(condition ?? '').trim()] ?? null;
}

const yen = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : null;
const landed = (offer: Obj) => {
  const listing = yen(offer?.ListingPrice?.Amount);
  if (listing == null) return null;
  return listing + (yen(offer?.Shipping?.Amount) ?? 0);
};
const subCondition = (offer: Obj) => String(offer?.SubCondition ?? '').toLowerCase().replace(/^like_new$/, 'mint');

export type MarketPrices = {
  /** コンディションごとの最安値（自分の出品を除く）。キーは new / mint / very_good / good / acceptable。 */
  byCondition: Record<string, number>;
  /** 全体の最安値（新品・中古すべて、自分の出品を除く）。 */
  lowest: number | null;
  /** カートの価格（カートを取っている出品の価格、送料込み）。 */
  buyBox: number | null;
  /** カートを取っているのが自分の出品か。 */
  buyBoxIsMine: boolean;
  /** 価格APIが返した出品の数（自分を含む）。 */
  offerCount: number;
};

/** getItemOffers の payload（中古・新品の2つ）から3つの価格を出す。 */
export function marketPrices(payloads: Array<Obj | null | undefined>): MarketPrices {
  const byCondition: Record<string, number> = {};
  let lowest: number | null = null, buyBox: number | null = null, buyBoxIsMine = false, offerCount = 0;
  for (const payload of payloads) {
    const offers: Obj[] = Array.isArray(payload?.Offers) ? payload!.Offers : [];
    offerCount += offers.length;
    for (const offer of offers) {
      const price = landed(offer);
      if (price == null || price <= 0) continue;
      if (offer.IsBuyBoxWinner === true && (buyBox == null || price < buyBox)) { buyBox = price; buyBoxIsMine = offer.MyOffer === true; }
      if (offer.MyOffer === true) continue;
      const key = subCondition(offer);
      if (key && (byCondition[key] == null || price < byCondition[key])) byCondition[key] = price;
      if (lowest == null || price < lowest) lowest = price;
    }
    // 出品一覧にカートの印が無いときは、まとめ（Summary）のカートの価格を使う。
    if (buyBox == null) {
      const boxes: Obj[] = Array.isArray(payload?.Summary?.BuyBoxPrices) ? payload!.Summary.BuyBoxPrices : [];
      for (const box of boxes) {
        const price = yen(box?.LandedPrice?.Amount) ?? landed(box);
        if (price != null && price > 0 && (buyBox == null || price < buyBox)) buyBox = price;
      }
    }
  }
  return { byCondition, lowest, buyBox, buyBoxIsMine, offerCount };
}

export function conditionLabel(key: string) {
  return LABELS[key] ?? key;
}
