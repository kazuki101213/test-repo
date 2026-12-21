// 2026-12-21 ユーザー指示：アプリとAmazonのページを行き来しなくていいように、Amazonの商品ページの拡張機能から、
// 出品中の在庫の価格を入れて「反映」すると、アプリと同じ仕組み（Edge関数 amazon-listing-price ＝ Amazonの公式API）で価格を変える。
// 価格の入力欄の横に「同じコンディションの最安値」「全体の最安値」「カートの価格」のボタンを出し、押すとその価格が入る。
// 同じASIN・同じコンディションの新しい在庫には、管理アプリと同じく「古い方の価格＋1円」（3点目は＋2円）を自動で反映する。
const COLUMNS = 'id,sku,lot_seq,created_at,asin,condition,status,sales_channel,is_accessory';
const supportedChannel = channel => /^(?:FBA|自己発送|Amazon)(?:[12１２])?$/.test(channel ?? '');
const text = value => String(value ?? '').trim();
const CONDITION_KEYS = { '新品': 'new', 'ほぼ新品': 'mint', '非常に良い': 'very_good', '良い': 'good', '可': 'acceptable' };

export function conditionKey(condition) {
  return CONDITION_KEYS[text(condition)] ?? null;
}

function older(a, b) {
  const sa = a.lot_seq ?? Number.MAX_SAFE_INTEGER, sb = b.lot_seq ?? Number.MAX_SAFE_INTEGER;
  if (sa !== sb) return sa - sb;
  const ca = a.created_at ?? '', cb = b.created_at ?? '';
  if (ca !== cb) return ca < cb ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** 価格を反映した在庫より新しい、同じASIN・同じコンディションの出品中の在庫を古い順に返す（管理アプリの amazonPriceFollow.ts と同じ決まり）。 */
export function followTargets(self, rows) {
  const asin = text(self.asin), condition = text(self.condition);
  if (!asin || !condition) return [];
  return rows.filter(row => row.id !== self.id && text(row.asin) === asin && text(row.condition) === condition
    && row.status === '出品中' && supportedChannel(row.sales_channel) && row.is_accessory === self.is_accessory
    && older(self, row) < 0).sort(older);
}

export const followPrice = (base, index) => base + index + 1;
export const serialOf = sku => String(sku ?? '').split(/[-_]/)[0] || String(sku ?? '');
const isYen = value => Number.isSafeInteger(value) && value > 0;

function priceFunction(call, body) {
  return call('/functions/v1/amazon-listing-price', { method: 'POST', body: JSON.stringify(body) });
}

async function readPrices(call, ids) {
  const rows = new Map();
  for (let start = 0; start < ids.length; start += 20) {
    const data = await priceFunction(call, { action: 'read', itemIds: ids.slice(start, start + 20) });
    for (const row of data?.rows ?? []) rows.set(row.id, row);
  }
  return rows;
}

async function itemsFor(call, asin) {
  const params = new URLSearchParams({ asin: 'eq.' + asin, status: 'eq.出品中', is_accessory: 'eq.false', select: COLUMNS, order: 'lot_seq.asc' });
  const rows = await call('/rest/v1/items?' + params);
  return (Array.isArray(rows) ? rows : []).filter(row => supportedChannel(row.sales_channel));
}

/** このASINで出品中の在庫と、それぞれの今のAmazonの価格、3つの相場の価格を返す。 */
export async function listingPrices(asin, call) {
  const items = await itemsFor(call, asin);
  if (!items.length) return { rows: [], market: null, marketError: null };
  const [prices, market] = await Promise.allSettled([
    readPrices(call, items.map(item => item.id)),
    priceFunction(call, { action: 'market', asin, accountId: 'amazon-2' }),
  ]);
  // 管理者でない人には、この欄を出さない（価格の読み書きは管理者だけ）。
  if (prices.status === 'rejected' && /管理者のみ/.test(prices.reason?.message ?? '')) return { rows: [], market: null, marketError: null };
  const priceRows = prices.status === 'fulfilled' ? prices.value : new Map();
  const rows = items.map(item => {
    const price = priceRows.get(item.id);
    return {
      id: item.id, serial: serialOf(item.sku), sku: item.sku, condition: item.condition, conditionKey: conditionKey(item.condition),
      salesChannel: item.sales_channel, price: price?.price ?? null, accountId: price?.accountId ?? null, sellerSku: price?.sellerSku ?? null,
      error: prices.status === 'rejected' ? (prices.reason?.message || 'Amazonの価格を読めませんでした。') : (price?.error ?? (price ? null : '価格を読めませんでした。')),
    };
  });
  return {
    rows,
    market: market.status === 'fulfilled' ? market.value : null,
    marketError: market.status === 'rejected' ? (market.reason?.message || '相場の価格を読めませんでした。') : null,
  };
}

/** 1つの在庫の価格を変え、反映を確かめられたら、同じASIN・コンディションの新しい在庫へ＋1円ずつ反映する。 */
export async function writeListingPrice({ asin, itemId, accountId, sellerSku, expectedPrice, price }, call) {
  if (!isYen(price)) throw new Error('1円以上の整数を入れてください。');
  if (!isYen(expectedPrice)) throw new Error('今の価格を読めていません。読み直してください。');
  const [self] = await call('/rest/v1/items?' + new URLSearchParams({ id: 'eq.' + itemId, select: COLUMNS }));
  if (!self || text(self.asin) !== asin) throw new Error('このページの商品と在庫のASINが合いません。読み直してください。');
  const written = await priceFunction(call, { action: 'write', source: 'extension', asin, itemId, accountId, sellerSku, expectedPrice, price });
  let verified = Boolean(written?.verified);
  if (!verified) verified = (await readPrices(call, [itemId]).catch(() => new Map())).get(itemId)?.price === price;
  const result = { verified, done: [], pending: [], failed: [] };
  // 元の在庫の価格がAmazonで反映されたと確かめられたときだけ、新しい在庫へ＋1円を反映する（管理アプリと同じ）。
  if (!verified) return result;
  const rows = await call('/rest/v1/items?' + new URLSearchParams({ asin: 'eq.' + text(self.asin), status: 'eq.出品中', select: COLUMNS }));
  for (const target of followTargets(self, Array.isArray(rows) ? rows : [])) {
    const serial = serialOf(target.sku), next = followPrice(price, result.done.length + result.pending.length);
    try {
      const row = (await readPrices(call, [target.id])).get(target.id);
      if (!row?.accountId || row.price == null) throw new Error(row?.error || 'Amazonの価格を確認できませんでした。');
      if (row.price === next) { result.done.push({ serial, price: next }); continue; }
      // 書き込む直前に、まだ同じASIN・コンディション・出品中で、元の在庫より新しいかを確かめ直す。
      const [fresh] = await call('/rest/v1/items?' + new URLSearchParams({ id: 'eq.' + target.id, select: COLUMNS }));
      if (!fresh || followTargets(self, [fresh]).length !== 1) throw new Error('在庫の情報が変わったため、変えていません。');
      const res = await priceFunction(call, { action: 'write', source: 'extension', asin: text(self.asin), itemId: target.id, accountId: row.accountId, sellerSku: row.sellerSku, expectedPrice: row.price, price: next });
      let ok = Boolean(res?.verified);
      if (!ok) ok = (await readPrices(call, [target.id]).catch(() => new Map())).get(target.id)?.price === next;
      (ok ? result.done : result.pending).push({ serial, price: next });
    } catch (error) {
      result.failed.push({ serial, reason: error?.message || '価格を反映できませんでした。' });
    }
  }
  return result;
}
