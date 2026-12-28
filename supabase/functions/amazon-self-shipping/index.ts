import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { amazonCredentials, AmazonAccountError, type AmazonAccountId } from '../_shared/amazonAccounts.ts';
import { expectedSellerIds } from '../_shared/amazonTenant.ts';

const marketplace = 'A1VC38T7YXB528';
const orderUrl = 'https://sellingpartnerapi-fe.amazon.com/orders/2026-01-01/orders';
// 3アプリ化 第5段階：出品者IDはアプリごとの設定から。設定が無いアプリは今までの値。
const expectedSeller = expectedSellerIds({ 'amazon-1': 'A1WI3OGPE43N2T', 'amazon-2': 'A3E7BXJWH9TP11' });
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};
class ShippingError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
type Obj = Record<string, unknown>;
const record = (value: unknown): Obj => value && typeof value === 'object' && !Array.isArray(value) ? value as Obj : {};
const array = (value: unknown): Obj[] => Array.isArray(value) ? value.map(record) : [];
const timestamp = (value: unknown) => typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN;
// 商品の行にキャンセルの依頼か実行があるか（Orders 2026-01-01 の ItemCancellation）。
export const lineCancelled = (line: Obj) => {
  const cancellation = record(line.cancellation);
  return Boolean(record(cancellation.cancellationExecution).cancelledBy || record(cancellation.cancellationRequest).requester);
};
const orderIdPattern = /^\d{3}-\d{7}-\d{7}$/;
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function matchOpenOrder(value: unknown, skus: Set<string>, asin: string, purchased: number) {
  const order = record(value);
  const fulfillment = record(order.fulfillment);
  const status = fulfillment.fulfillmentStatus;
  if (typeof order.orderId !== 'string' || !orderIdPattern.test(order.orderId) ||
      record(order.salesChannel).marketplaceId !== marketplace || fulfillment.fulfilledBy !== 'MERCHANT' ||
      (status !== 'UNSHIPPED' && status !== 'PARTIALLY_SHIPPED')) return [];
  const created = timestamp(order.createdTime);
  if (!Number.isFinite(created) || created < purchased) return [];
  return array(order.orderItems).flatMap(item => {
    const product = record(item.product);
    const quantities = record(item.fulfillment);
    if (typeof item.orderItemId !== 'string' || !item.orderItemId ||
        typeof product.sellerSku !== 'string' || !skus.has(product.sellerSku) || product.asin !== asin ||
        item.quantityOrdered !== 1 || lineCancelled(item) ||
        quantities.quantityUnfulfilled === 0 || Number(quantities.quantityFulfilled ?? 0) > 0 ||
        (status === 'PARTIALLY_SHIPPED' && quantities.quantityUnfulfilled !== 1)) return [];
    const deadline = timestamp(record(fulfillment.shipByWindow).latestDateTime);
    return [{ orderId: order.orderId as string, orderItemId: item.orderItemId, amazonSku: product.sellerSku,
      shipBy: Number.isFinite(deadline) ? new Date(deadline).toISOString() : null }];
  });
}

// 自己発送の出荷通知（2026-12-28）：納品者が選べる配送業者。値はAmazonのCarrierCode（amzn-base.xsd の列挙）。
export const carriers: Record<string, { code: string; label: string }> = {
  yamato: { code: 'YAMATO TRANSPORT', label: 'ヤマト運輸' },
  japanpost: { code: 'Japan Post', label: '日本郵便' },
  sagawa: { code: 'SAGAWA EXPRESS', label: '佐川急便' },
};
export function normalizeTracking(value: unknown) {
  const digits = typeof value === 'string' ? value.normalize('NFKC').replace(/[\s-]/g, '') : '';
  return /^[0-9]{10,14}$/.test(digits) ? digits : null;
}

async function amazonToken(account: AmazonAccountId) {
  const { clientId, clientSecret, refreshToken, sellerId } = amazonCredentials(account);
  if (!expectedSeller[account] || sellerId !== expectedSeller[account]) throw new ShippingError(503, 'Amazonの販売アカウント設定を確認してください。');
  const authentication = await fetch('https://api.amazon.com/auth/o2/token', {
    method: 'POST', signal: AbortSignal.timeout(8000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken }),
  });
  const token = authentication.ok ? (await authentication.json()).access_token : null;
  if (typeof token !== 'string' || !token) throw new ShippingError(502, 'Amazonの認可を確認してください。');
  return token;
}

// 注文の中の、送った商品（orderItemId）の今の出荷状態。送った結果が分からなかったときの確かめに使う。
// shipped＝出荷済み、open＝はっきり未出荷、other＝キャンセルなど・分からない。
export function itemShipState(value: unknown, orderItemId: string): 'shipped' | 'open' | 'other' {
  const order = record(record(value).order ?? value);
  const status = record(order.fulfillment).fulfillmentStatus;
  const line = array(order.orderItems).find(item => item.orderItemId === orderItemId);
  if (!line || lineCancelled(line)) return 'other';
  if (status === 'SHIPPED') return 'shipped';
  if (status !== 'UNSHIPPED' && status !== 'PARTIALLY_SHIPPED') return 'other';
  const quantities = record(line.fulfillment);
  if (typeof quantities.quantityFulfilled === 'number' && quantities.quantityFulfilled > 0) return 'shipped';
  // はっきり「1個未出荷・0個出荷済み」のときだけ未出荷とみなす（数量が書かれていなければ分からない扱い）。
  if (quantities.quantityUnfulfilled === 1 && Number(quantities.quantityFulfilled ?? 0) === 0) return 'open';
  return 'other';
}

async function orderStatus(account: AmazonAccountId, orderId: string, orderItemId: string) {
  const token = await amazonToken(account);
  const response = await fetch(orderUrl + '/' + encodeURIComponent(orderId) + '?includedData=FULFILLMENT,CANCELLATION', {
    headers: { 'x-amz-access-token': token, 'User-Agent': 'BussanDelivery/1.0' }, signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new ShippingError(502, 'Amazonの注文の状態を確認できませんでした。時間をおいて再試行してください。');
  return itemShipState(await response.json(), orderItemId);
}

async function confirmShipment(account: AmazonAccountId, orderId: string, orderItemId: string, carrierCode: string, trackingNumber: string, shipDate: string) {
  const token = await amazonToken(account);
  const response = await fetch('https://sellingpartnerapi-fe.amazon.com/orders/v0/orders/' + encodeURIComponent(orderId) + '/shipmentConfirmation', {
    method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { 'x-amz-access-token': token, 'User-Agent': 'BussanDelivery/1.0', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      marketplaceId: marketplace,
      packageDetail: { packageReferenceId: '1', carrierCode, trackingNumber, shipDate, orderItems: [{ orderItemId, quantity: 1 }] },
    }),
  });
  if (response.status === 204 || response.status === 200) return;
  const text = await response.text().catch(() => '');
  const detail = (() => { try { return array(record(JSON.parse(text)).errors).map(e => String(e.message ?? e.code ?? '')).filter(Boolean).join(' / '); } catch { return ''; } })();
  if (response.status === 429) throw new ShippingError(429, 'Amazonが混み合っています。少し時間をおいてもう一度押してください。');
  // 5xx は受け付けたか分からないので、ふつうの Error にして「結果不明」として扱う（呼び出し側で注文の状態を確かめる）。
  if (response.status >= 500) throw new Error('amazon ' + response.status);
  throw new ShippingError(response.status === 400 ? 400 : 502,
    'Amazonが出荷通知を受け付けませんでした' + (detail ? '：' + detail.slice(0, 200) : '。追跡番号と配送業者を確かめてください。'));
}

const japanDate = (iso: string) => new Date(Date.parse(iso) + 9 * 3600_000).toISOString().slice(0, 10);

type ConfirmInput = {
  itemId: string; account: AmazonAccountId; skus: Set<string>; asin: string; purchased: number; staffId: string;
  carrier: { code: string; label: string }; trackingNumber: string;
  // 送る前に読んだ商品の状態。送っている間に商品が変わっていたら、出荷日は入れずに夜1時の取り込みに任せる。
  snapshot: { status: string; updatedAt: string };
};
// 結果が分からなかった送信を、注文がまだ未出荷でも送り直してよいとみなすまでの時間。
// Amazonの注文の状態はふつう数分で変わるので、30分たっても未出荷なら届いていなかったと判断する。
const unknownRetryAfter = 30 * 60_000;

// アプリ側に出荷日を入れる（夜1時の取り込みと同じDB関数）。入らなくても夜1時の取り込みで入るので失敗にはしない。
// deno-lint-ignore no-explicit-any
async function recordShipped(svc: any, itemId: string, account: AmazonAccountId, shipDate: string, snapshot?: { status: string; updatedAt: string }) {
  const item = await svc.from('items').select('sku,asin,status,updated_at,shipped_on').eq('id', itemId).maybeSingle();
  if (item.error || !item.data) return false;
  if (item.data.shipped_on) return true;
  const result = await svc.rpc('apply_amazon_self_dispatch', {
    p_item: itemId, p_account: account, p_sku: item.data.sku, p_asin: item.data.asin,
    p_status: snapshot?.status ?? item.data.status, p_updated_at: snapshot?.updatedAt ?? item.data.updated_at,
    p_shipped_on: japanDate(shipDate),
  });
  return !result.error && result.data === true;
}

export async function confirmFlow(input: ConfirmInput) {
  const svc = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false }, db: { schema: 'app' },
  });
  const table = () => svc.from('amazon_self_ship_confirmations');
  const live = await table().select('id,status,order_id,order_item_id,ship_date,created_at')
    .eq('item_id', input.itemId).in('status', ['sending', 'confirmed']).maybeSingle();
  if (live.error) throw new ShippingError(502, '出荷通知の記録を確認できませんでした。');
  if (live.data?.status === 'confirmed') {
    const shippedRecorded = await recordShipped(svc, input.itemId, input.account, live.data.ship_date);
    return { confirmed: true, already: true, shippedRecorded };
  }
  if (live.data?.status === 'sending') {
    if (Date.now() - Date.parse(live.data.created_at) < 120_000) {
      throw new ShippingError(409, 'いまAmazonに送っているところです。1〜2分待ってから画面を開き直してください。');
    }
    // 前回は結果が分からなかった。Amazonの注文が出荷済みなら、送れていたとして記録する。
    const state = await orderStatus(input.account, live.data.order_id, live.data.order_item_id);
    const waited = Date.now() - Date.parse(live.data.created_at);
    if (state === 'shipped') {
      await table().update({ status: 'confirmed', confirmed_at: new Date().toISOString(), error: null }).eq('id', live.data.id).eq('status', 'sending');
      const shippedRecorded = await recordShipped(svc, input.itemId, input.account, live.data.ship_date);
      return { confirmed: true, already: true, shippedRecorded };
    }
    if (state !== 'open') {
      throw new ShippingError(409, 'Amazonの注文の状態を確かめられませんでした（キャンセルなどの可能性）。セラーセントラルで確かめて、管理者に連絡してください。');
    }
    if (waited < unknownRetryAfter) {
      // まだ未出荷に見えても、Amazonが受け付けて反映が遅れているだけかもしれないので、すぐには送り直さない。
      throw new ShippingError(409, '前回の連絡の結果をAmazonで確かめているところです。' +
        Math.ceil((unknownRetryAfter - waited) / 60_000) + '分ほどたってから、もう一度押してください（二重には送りません）。');
    }
    await table().update({ status: 'failed', error: '30分たっても未出荷のため、届いていなかったとして送り直し' }).eq('id', live.data.id).eq('status', 'sending');
  }

  const order = await findOrder(input.account, input.skus, input.asin, input.purchased);
  const shipDate = new Date().toISOString();
  const inserted = await table().insert({
    item_id: input.itemId, account: input.account, order_id: order.orderId, order_item_id: order.orderItemId,
    carrier_code: input.carrier.code, tracking_no: input.trackingNumber, ship_date: shipDate, requested_by: input.staffId,
  }).select('id').single();
  if (inserted.error) {
    if (inserted.error.code === '23505') throw new ShippingError(409, 'いまAmazonに送っているところです。1〜2分待ってから画面を開き直してください。');
    throw new ShippingError(502, '出荷通知の記録を作れませんでした。');
  }
  try {
    await confirmShipment(input.account, order.orderId, order.orderItemId, input.carrier.code, input.trackingNumber, shipDate);
  } catch (error) {
    if (error instanceof ShippingError) {
      await table().update({ status: 'failed', error: error.message.slice(0, 500) }).eq('id', inserted.data.id).eq('status', 'sending');
      throw error;
    }
    // 届いたか分からない：「送信中」のまま残す。2分後にもう一度押すと、注文の状態を見て二重に送らないようにする。
    throw new ShippingError(502, 'Amazonから返事がありませんでした。少し待ってから、もう一度押してください（二重には送りません）。');
  }
  await table().update({ status: 'confirmed', confirmed_at: new Date().toISOString() }).eq('id', inserted.data.id);
  const shippedRecorded = await recordShipped(svc, input.itemId, input.account, shipDate, input.snapshot);
  return { confirmed: true, already: false, orderId: order.orderId, carrier: input.carrier.label, trackingNumber: input.trackingNumber, shippedRecorded };
}

async function findOrder(account: AmazonAccountId, skus: Set<string>, asin: string, purchased: number) {
  const { sellerId } = amazonCredentials(account);
  if (!expectedSeller[account] || sellerId !== expectedSeller[account]) throw new ShippingError(503, 'Amazonの販売アカウント設定を確認してください。');
  const token = await amazonToken(account);

  const params = new URLSearchParams({
    marketplaceIds: marketplace, fulfilledBy: 'MERCHANT', fulfillmentStatuses: 'UNSHIPPED,PARTIALLY_SHIPPED',
    includedData: 'FULFILLMENT,CANCELLATION', createdAfter: new Date(purchased).toISOString(), maxResultsPerPage: '100',
  });
  const candidates = new Map<string, ReturnType<typeof matchOpenOrder>[number]>();
  const visited = new Set<string>();
  for (;;) {
    const response = await fetch(orderUrl + '?' + params, {
      headers: { 'x-amz-access-token': token, 'User-Agent': 'BussanDelivery/1.0' }, signal: AbortSignal.timeout(8000),
    });
    if (response.status === 429) throw new ShippingError(429, 'Amazonの注文照会が混み合っています。少し時間をおいて再試行してください。');
    if (!response.ok) throw new ShippingError(502, 'Amazonの注文を取得できません。販売アカウントの接続と権限を確認してください。');
    const page = await response.json();
    if (!Array.isArray(page.orders)) throw new ShippingError(502, 'Amazonの注文一覧を確認できませんでした。');
    for (const order of page.orders) {
      for (const item of matchOpenOrder(order, skus, asin, purchased)) {
        candidates.set(item.orderId + ':' + item.orderItemId, item);
      }
    }
    if (candidates.size > 1) throw new ShippingError(409, '該当する未出荷の注文が複数あります。セラーセントラルで対象を確認してください。');
    const next = page.pagination?.nextToken;
    if (next == null || next === '') break;
    if (typeof next !== 'string' || visited.has(next) || visited.size >= 9) {
      throw new ShippingError(502, 'Amazonの注文一覧を最後まで照合できませんでした。');
    }
    visited.add(next);
    params.set('paginationToken', next);
  }
  if (!candidates.size) throw new ShippingError(404, 'この商品の未出荷注文を確認できませんでした。');
  return [...candidates.values()][0];
}

// 2026-12-28：未出荷の注文が無いとき、すでにAmazonへ発送の連絡が済んでいる注文かを見る（2607：セラーセントラルで先に連絡済みだった）。
// 済んでいれば画面に「連絡は済んでいます」と出す。追跡番号は末尾4桁だけ返す。
export function matchShippedOrder(value: unknown, skus: Set<string>, asin: string, purchased: number) {
  const order = record(value);
  const fulfillment = record(order.fulfillment);
  const status = fulfillment.fulfillmentStatus;
  if (typeof order.orderId !== 'string' || !orderIdPattern.test(order.orderId) ||
      record(order.salesChannel).marketplaceId !== marketplace || fulfillment.fulfilledBy !== 'MERCHANT' ||
      (status !== 'SHIPPED' && status !== 'PARTIALLY_SHIPPED')) return [];
  const created = timestamp(order.createdTime);
  if (!Number.isFinite(created) || created < purchased) return [];
  const deadline = timestamp(record(fulfillment.shipByWindow).latestDateTime);
  return array(order.orderItems).flatMap(item => {
    const product = record(item.product);
    if (typeof item.orderItemId !== 'string' || !item.orderItemId ||
        typeof product.sellerSku !== 'string' || !skus.has(product.sellerSku) || product.asin !== asin ||
        item.quantityOrdered !== 1 || lineCancelled(item) || record(item.fulfillment).quantityFulfilled !== 1) return [];
    const packages = array(order.packages).filter(pkg =>
      !['CANCELED', 'CANCELLED'].includes(String(record(pkg.packageStatus).status)) &&
      array(pkg.packageItems).some(line => line.orderItemId === item.orderItemId && line.quantity === 1));
    if (packages.length > 1) return [];
    const pkg = packages[0] ?? {};
    const shipped = timestamp(pkg.shipTime);
    const tracking = typeof pkg.trackingNumber === 'string' ? pkg.trackingNumber.replace(/\s/g, '') : '';
    return [{
      orderId: order.orderId as string, orderItemId: item.orderItemId, amazonSku: product.sellerSku,
      carrier: typeof pkg.carrier === 'string' && pkg.carrier ? pkg.carrier : null,
      trackingLast4: tracking.length >= 4 ? tracking.slice(-4) : null,
      shipTime: Number.isFinite(shipped) ? new Date(shipped).toISOString() : null,
      shipBy: Number.isFinite(deadline) ? new Date(deadline).toISOString() : null,
      late: Number.isFinite(shipped) && Number.isFinite(deadline) && shipped > deadline,
    }];
  });
}

// 連絡済みの注文を探す。見つからない・決められない・取れないときは null（もとの「見つからない」表示のまま）。
async function findShippedOrder(account: AmazonAccountId, skus: Set<string>, asin: string, purchased: number) {
  try {
    const token = await amazonToken(account);
    const params = new URLSearchParams({
      marketplaceIds: marketplace, fulfilledBy: 'MERCHANT', fulfillmentStatuses: 'SHIPPED,PARTIALLY_SHIPPED',
      includedData: 'FULFILLMENT,PACKAGES', createdAfter: new Date(purchased).toISOString(), maxResultsPerPage: '100',
    });
    const found = new Map<string, ReturnType<typeof matchShippedOrder>[number]>();
    const visited = new Set<string>();
    for (;;) {
      const response = await fetch(orderUrl + '?' + params, {
        headers: { 'x-amz-access-token': token, 'User-Agent': 'BussanDelivery/1.0' }, signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) return null;
      const page = await response.json();
      if (!Array.isArray(page.orders)) return null;
      for (const order of page.orders) {
        for (const item of matchShippedOrder(order, skus, asin, purchased)) found.set(item.orderId + ':' + item.orderItemId, item);
      }
      if (found.size > 1) return null;
      const next = page.pagination?.nextToken;
      if (next == null || next === '') break;
      if (typeof next !== 'string' || visited.has(next) || visited.size >= 9) return null;
      visited.add(next);
      params.set('paginationToken', next);
    }
    return found.size === 1 ? [...found.values()][0] : null;
  } catch {
    return null;
  }
}

export async function handler(request: Request): Promise<Response> {
  const reply = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return reply(405, { error: 'POSTのみ利用できます。' });
  try {
    const authorization = request.headers.get('authorization') ?? '';
    const token = /^Bearer\s+(\S+)$/i.exec(authorization)?.[1];
    if (!token) throw new ShippingError(401, 'ログインが必要です。');
    const client = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
      auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: authorization } }, db: { schema: 'app' },
    });
    const user = await client.auth.getUser(token);
    if (user.error || !user.data.user) throw new ShippingError(401, '再ログインしてください。');
    const body = record(await request.json().catch(() => null));
    const { itemId } = body;
    if (typeof itemId !== 'string' || !uuidPattern.test(itemId)) throw new ShippingError(400, '対象商品を指定してください。');
    const confirming = body.action === 'confirm';
    if (body.action !== undefined && !confirming) throw new ShippingError(400, '操作を確認できません。');
    const carrier = confirming ? carriers[String(body.carrier)] : undefined;
    const trackingNumber = confirming ? normalizeTracking(body.trackingNumber) : null;
    if (confirming && !carrier) throw new ShippingError(400, '配送業者を選んでください。');
    if (confirming && !trackingNumber) throw new ShippingError(400, '追跡番号は数字10〜14桁で入れてください（ハイフンはあってもなくても大丈夫です）。');
    const [identity, result] = await Promise.all([
      client.rpc('current_staff_id'),
      client.from('items').select('sku,asin,purchased_at,sales_channel,status,shipped_on,deliverer_id,is_accessory,updated_at').eq('id', itemId).maybeSingle(),
    ]);
    if (identity.error || !identity.data) throw new ShippingError(403, '利用権限を確認できません。');
    const staff = await client.from('staff').select('role,is_active').eq('id', identity.data).maybeSingle();
    const item = result.data;
    if (result.error || !item) throw new ShippingError(404, '対象商品を確認できません。');
    if (staff.error || !staff.data?.is_active || (staff.data.role !== 'admin' && item.deliverer_id !== identity.data)) {
      throw new ShippingError(403, 'この商品の自己発送を操作できません。');
    }
    const channel = item.sales_channel;
    if (!['自己発送', '自己発送1', '自己発送2'].includes(channel) || item.status !== '取引中' ||
        item.shipped_on || (item.is_accessory && !/^\d+[a-z]*c-/i.test(item.sku))) {
      throw new ShippingError(409, '未出荷で取引中の自己発送商品を選んでください。');
    }
    const purchased = Date.parse(item.purchased_at + 'T00:00:00+09:00');
    if (!Number.isFinite(purchased) || purchased > Date.now() || !/^[A-Z0-9]{10}$/.test(item.asin ?? '')) {
      throw new ShippingError(409, '在庫の仕入日とASINを確認してください。');
    }
    const aliases = await client.from('item_sku_aliases').select('sku').eq('item_id', itemId);
    if (aliases.error || !aliases.data) throw new ShippingError(502, '商品のSKU履歴を確認できませんでした。');
    const account = channel === '自己発送2' ? 'amazon-2' : 'amazon-1';
    const skus = new Set([item.sku, ...aliases.data.map(row => row.sku)]);
    if (!confirming) {
      let order: Awaited<ReturnType<typeof findOrder>>;
      try {
        order = await findOrder(account, skus, item.asin, purchased);
      } catch (error) {
        if (error instanceof ShippingError && error.status === 404) {
          const done = await findShippedOrder(account, skus, item.asin, purchased);
          if (done) {
            return reply(200, { alreadyShipped: true, orderId: done.orderId, amazonSku: done.amazonSku, carrier: done.carrier,
              trackingLast4: done.trackingLast4, shipTime: done.shipTime, shipBy: done.shipBy, late: done.late, account });
          }
        }
        throw error;
      }
      return reply(200, { orderId: order.orderId, amazonSku: order.amazonSku, shipBy: order.shipBy, account });
    }
    return reply(200, await confirmFlow({
      itemId, account, skus, asin: item.asin, purchased, staffId: identity.data as string,
      carrier: carrier!, trackingNumber: trackingNumber!, snapshot: { status: item.status, updatedAt: item.updated_at },
    }));
  } catch (error) {
    return error instanceof ShippingError || error instanceof AmazonAccountError ? reply(error.status, { error: error.message })
      : reply(502, { error: 'Amazonの注文確認に失敗しました。時間をおいて再試行してください。' });
  }
}

if (import.meta.main) Deno.serve(handler);
