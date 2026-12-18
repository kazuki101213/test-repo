// 総合管理表の「商品リスト」と同じジャンル別の振込率。
const payoutRates = new Map<string, number>([
  ['家電＆カメラ', 85],
  ['ホーム&キッチン', 85],
  ['DIY・工具・ガーデン', 85],
  ['文房具・オフィス用品', 85],
  ['ゲーム用アクセサリー', 85],
  ['ペット用品', 85],
  ['ベビー用品・マタニティ', 85],
  ['ビューティー', 90],
  // 2026-12-07 ユーザー指示：電動歯ブラシなど（Amazonの一番上のカテゴリが「ドラッグストア」）。
  // Amazonの販売手数料はビューティーと同じ（10%、1,500円以下は8%）なので同じ90%。
  ['ドラッグストア', 90],
  ['ホビー', 90],
  ['おもちゃ', 90],
  ['楽器・音響機器', 90],
  ['スポーツ&アウトドア', 90],
  ['車&バイク', 90],
  ['パソコン・周辺機器', 92],
  ['ゲーム本体', 92],
  ['産業・研究開発用品', 92],
]);

export const PRODUCT_GENRES = [...payoutRates.keys()];

// Amazonのカテゴリ名（一番上）とジャンル名で書き方が違うもの。全角・半角と空白の違いは比べる前にそろえる。
const genreAliases = new Map<string, string>([
  ['ベビー&マタニティ', 'ベビー用品・マタニティ'],
]);
const normalizeGenre = (value: string) => value.normalize('NFKC').replace(/\s/g, '');

/**
 * 2026-12-07 Amazonのカテゴリ（一番上の名前）からジャンルを決める。決まらなければ空文字。
 * 例：「家電＆カメラ」→ 家電＆カメラ、「ドラッグストア」→ ドラッグストア、「ベビー＆マタニティ」→ ベビー用品・マタニティ。
 */
export function genreForCategory(category: string | null | undefined): string {
  if (!category) return '';
  const name = normalizeGenre(category);
  const alias = [...genreAliases].find(([from]) => normalizeGenre(from) === name)?.[1];
  return alias ?? PRODUCT_GENRES.find(genre => normalizeGenre(genre) === name) ?? '';
}
export const PRODUCT_TURNOVER = ['高', '中', '低'];
export const PRODUCT_SHIPPING_CATEGORIES = [
  { value: 'モ', label: 'モニター（モ）', defaultSize: '140' },
  { value: 'ブ', label: 'ブルーレイレコーダー（ブ）', defaultSize: '100' },
  // 2026-12-18 ユーザー指示：「小物」はなくし、Amazonの区分（小型・標準・大型・特大型）を箱の大きさから自動で決める。
  { value: '小', label: 'Amazonの区分（小型・標準・大型・特大型）', defaultSize: '' },
];
export const PRODUCT_SHIPPING_SIZES = [
  '60', '80', '100', '120', '140', '160', '180', '200', 'ネコポス',
  '宅急便コンパクト', 'ゆうパケットプラス', 'ゆうパケットポストmini', 'ゆうパケットポスト', 'ゆうパケット',
];

export function estimateProductAmounts(genre: string, price: number | null) {
  const rate = payoutRates.get(genre);
  if (rate === undefined || price === null || !Number.isSafeInteger(price) || price < 0) {
    return { payout_estimate: null, target_cost: null };
  }

  // Choose the target bracket before rounding the payout to whole yen.
  const payoutHundredths = BigInt(price) * BigInt(rate);
  const targetRate = payoutHundredths <= 1_000_000n ? 77n : payoutHundredths <= 5_000_000n ? 80n : 83n;
  return {
    payout_estimate: Number((payoutHundredths + 50n) / 100n),
    target_cost: Number((payoutHundredths * targetRate + 5000n) / 10000n),
  };
}
