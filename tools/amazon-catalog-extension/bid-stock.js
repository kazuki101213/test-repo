// 2026-12-11 ユーザー指示：ヤフオクの入札の帯に「販売先がAmazonの在庫／在庫の上限」を、入札ボタンの左に出す。
// 商品データ（public-bid-catalog）の amazonStock（販売先がFBA・自己発送の在庫）と stockLimit（在庫過多NGの基準）を使う。
// 入札シートC列の型番（入札用URLの &model=）で商品を探す。見つからない・複数に当たるときは出さない（推測しない）。

const normalize = value => String(value ?? '').normalize('NFKC').toUpperCase().replace(/\s+/g, '');

export function findBidStock(catalog, model) {
  const key = normalize(model);
  if (!key || !catalog || !Array.isArray(catalog.bd) || !Array.isArray(catalog.monitor)) return null;
  const hits = [];
  for (const kind of ['bd', 'monitor']) {
    for (const item of catalog[kind]) {
      if (normalize(item?.model) !== key) continue;
      const stock = item.amazonStock, limit = item.stockLimit;
      if (!Number.isSafeInteger(stock) || stock < 0 || !Number.isSafeInteger(limit) || limit <= 0) continue;
      hits.push({ stock, limit });
    }
  }
  if (!hits.length) return null;
  // 同じ型番が複数あっても、数字が全部同じならそれを出す。違えば出さない。
  return hits.every(h => h.stock === hits[0].stock && h.limit === hits[0].limit) ? hits[0] : null;
}

const CACHE_MS = 5 * 60 * 1000;
let cached = null;

export async function bidStock(model, api, publicKey, fetcher = fetch, now = Date.now) {
  if (!cached || now() - cached.at > CACHE_MS) {
    const response = await fetcher(api + '/functions/v1/public-bid-catalog', {
      headers: { apikey: publicKey }, cache: 'no-store',
    });
    if (!response.ok) throw new Error('商品データを読めませんでした（' + response.status + '）');
    cached = { at: now(), catalog: await response.json() };
  }
  return findBidStock(cached.catalog, model);
}
