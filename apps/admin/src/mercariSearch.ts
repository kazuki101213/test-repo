// 商品リストの型番からメルカリの検索結果を開く（2026-11-22 ユーザー指定）。
// 2026-12-05 ユーザー指示：拡張機能（Amazon商品リスト登録）の型番の隣のリンクと同じく、価格の範囲を入れて新しい順で開く。
// 商品リストの価格を使う：下限は仕入れ目標金額の0.5倍、上限は販売想定金額の1.2倍（どちらも円未満は切り上げ）。
// 販売想定金額がなければ、今までどおり型番だけで検索する。販売状況では絞らない。
export type MercariRange = { market?: number | null; target?: number | null };

const positive = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

export function mercariSearchUrl(modelNo: string, range: MercariRange | null = null): string {
  const keyword = modelNo.normalize('NFKC').replace(/\s+/g, ' ').trim();
  let url = 'https://jp.mercari.com/search?keyword=' + encodeURIComponent(keyword);
  const market = range?.market;
  const target = range?.target;
  if (positive(market)) {
    if (positive(target)) url += '&price_min=' + Math.floor((target * 5 + 9) / 10);
    url += '&price_max=' + Math.floor((market * 12 + 9) / 10) + '&sort=created_time&order=desc';
  }
  return url;
}
