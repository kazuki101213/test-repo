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

// 2026-12-31 ユーザー指示：価格変更のカードは、Amazonの返事を待たずにアプリの金額ですぐ出す。
// アプリの金額（planned_price）は、拡張機能・アプリで価格を変えると5分以内に同じ金額へそろう（20261231120000）。
// そろうまでの間は、変えた記録（amazon_price_updates）の金額の方が新しい。
const LOCAL_COLUMNS = COLUMNS + ',planned_price,amazon_listing_submissions(account_id,sku,asin,sales_channel,state,created_at),item_sku_aliases(sku),amazon_price_updates(price,created_at)';
const RECENT_UPDATE_MS = 30 * 60 * 1000;
const newest = rows => (Array.isArray(rows) ? rows : []).reduce((best, row) => (!best || Date.parse(row.created_at) > Date.parse(best.created_at) ? row : best), null);

// 書き込み先のアカウントとSKUを、Amazonに聞かずに決める（Edge関数 amazon-listing-price の bindPriceItems・channelAccount と同じ決まり）。
// 決められない在庫は null のままにして、Amazonから読むまで「反映」を押せないようにする。
function localTarget(item) {
  const aliases = (item.item_sku_aliases ?? []).map(alias => alias.sku);
  const receipt = newest((item.amazon_listing_submissions ?? []).filter(row => row.state === 'verified' && row.asin === item.asin && row.sales_channel === item.sales_channel));
  if (receipt) return receipt.sku === item.sku || aliases.includes(receipt.sku) ? { accountId: receipt.account_id, sellerSku: receipt.sku } : { accountId: null, sellerSku: null };
  const channel = String(item.sales_channel ?? '');
  const accountId = /[2２]$/.test(channel) ? 'amazon-2' : /[1１]$/.test(channel) ? 'amazon-1' : null;
  return accountId && !aliases.some(sku => sku !== item.sku) ? { accountId, sellerSku: item.sku } : { accountId: null, sellerSku: null };
}

function localPrice(item, now) {
  const update = newest(item.amazon_price_updates);
  if (update && now - Date.parse(update.created_at) < RECENT_UPDATE_MS && isYen(update.price)) return update.price;
  return isYen(item.planned_price) ? item.planned_price : null;
}

/** このASINで出品中の在庫を、アプリの金額で返す（Amazonには聞かない）。管理者でない人には何も返さない。 */
export async function listingItems(asin, call, now = Date.now()) {
  const items = select => call('/rest/v1/items?' + new URLSearchParams({ asin: 'eq.' + asin, status: 'eq.出品中', is_accessory: 'eq.false', select, order: 'lot_seq.asc' }));
  const [admin, found] = await Promise.all([
    call('/rest/v1/rpc/is_admin', { method: 'POST', body: '{}' }),
    // 出品の記録などを一緒に読めなかったときは、在庫だけ出す（価格と書き込み先はAmazonから読むのを待つ）。
    items(LOCAL_COLUMNS).catch(error => { if (error?.code === 'login-required') throw error; return items(COLUMNS); }),
  ]);
  // 管理者でない人には、この欄を出さない（価格の読み書きは管理者だけ）。
  if (admin !== true) return { rows: [] };
  return { rows: (Array.isArray(found) ? found : []).filter(item => supportedChannel(item.sales_channel)).map(item => ({
    id: item.id, serial: serialOf(item.sku), condition: item.condition, conditionKey: conditionKey(item.condition),
    salesChannel: item.sales_channel, price: localPrice(item, now), ...localTarget(item),
  })) };
}

/** 出品中の在庫の、今のAmazonの価格。 */
export async function listingPrices(itemIds, call) {
  const prices = await readPrices(call, itemIds);
  return { rows: itemIds.map(id => {
    const row = prices.get(id);
    return { id, price: row?.price ?? null, accountId: row?.accountId ?? null, sellerSku: row?.sellerSku ?? null, error: row?.error ?? (row?.price == null ? '価格を読めませんでした。' : null) };
  }) };
}

/** 相場の3つの価格（同じコンディションの最安値・全体の最安値・カート）。 */
export function listingMarket(asin, call) {
  return priceFunction(call, { action: 'market', asin, accountId: 'amazon-2' });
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
      if (row.price === next) { result.done.push({ id: target.id, serial, price: next }); continue; }
      // 書き込む直前に、まだ同じASIN・コンディション・出品中で、元の在庫より新しいかを確かめ直す。
      const [fresh] = await call('/rest/v1/items?' + new URLSearchParams({ id: 'eq.' + target.id, select: COLUMNS }));
      if (!fresh || followTargets(self, [fresh]).length !== 1) throw new Error('在庫の情報が変わったため、変えていません。');
      const res = await priceFunction(call, { action: 'write', source: 'extension', asin: text(self.asin), itemId: target.id, accountId: row.accountId, sellerSku: row.sellerSku, expectedPrice: row.price, price: next });
      let ok = Boolean(res?.verified);
      if (!ok) ok = (await readPrices(call, [target.id]).catch(() => new Map())).get(target.id)?.price === next;
      (ok ? result.done : result.pending).push({ id: target.id, serial, price: next });
    } catch (error) {
      result.failed.push({ serial, reason: error?.message || '価格を反映できませんでした。' });
    }
  }
  return result;
}
