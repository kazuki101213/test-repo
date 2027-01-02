import { batteryInput } from './shipping.js';
import { API, PUBLIC_KEY } from './public-config.js';
import {
  PRODUCT_GENRES, PRODUCT_TURNOVER,
  PRODUCT_SHIPPING_CATEGORIES, PRODUCT_SHIPPING_SIZES,
} from './product-estimates.js';

const adminOrigins = [
  'https://test-repo-delivery.vercel.app',
  'https://bussan-delivery.vercel.app',
  'https://bussan-admin.vercel.app',
];
const sessionKey = 'sb-' + new URL(API).hostname.split('.')[0] + '-auth-token';
const loginRequired = () => Object.assign(
  new Error('管理アプリのログインが必要です。'), { code: 'login-required' });
const adminPatterns = adminOrigins.map(origin => origin + '/*');
const columns = 'id,asin,product_no,model_no,maker,genre,turnover,list_price,payout_estimate,target_profit_rate,is_active,owner_staff_id,color,variant_label,variant_no,shipping_category,shipping_size,amazon_size_tier,note';
const optionColumns = 'id,product_id,variant_no,label,color,turnover,list_price,payout_estimate,target_profit_rate,is_active,note,product_no';
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
let sessionLookup;
let retryInBackgroundAfter = 0;

// 管理アプリに登録済みのKeepa APIキー（価格巡回と同じ）。管理者だけが受け取れる（2026-11-30）。
let sharedKeepaKeyCache = null;
export async function sharedKeepaKey() {
  if (sharedKeepaKeyCache) return sharedKeepaKeyCache;
  const key = await request('/rest/v1/rpc/catalog_keepa_key', await getSession(), { method: 'POST', body: '{}' });
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{20,128}$/.test(key)) return null;
  return (sharedKeepaKeyCache = key);
}

// 2026-12-11 ユーザー指示「Macで開けるようにして」：仕入れリストのヤフオクの購入手続きに納品担当者の住所を入れる（yahoo-address-fill.js）。
export async function draftFillAddress(draftId, aid) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(String(draftId || ''))) throw new Error('仕入れリストのIDを確認できません。');
  if (!/^[a-z]?\d{6,12}$/i.test(String(aid || ''))) throw new Error('オークションIDを確認できません。');
  return request('/rest/v1/rpc/purchase_draft_fill_address', await getSession(), { method: 'POST', body: JSON.stringify({ p_draft_id: draftId, p_marketplace_item_id: aid }) });
}

export function validateAsin(asin) {
  if (typeof asin !== 'string' || !/^[A-Z0-9]{10}$/.test(asin)) throw new Error('ASINを確認できません。');
  return asin;
}

async function readTabSession(tabId) {
  try {
    const [entry] = await chrome.scripting.executeScript({
      target: { tabId },
      args: [sessionKey, adminOrigins],
      func: (key, origins) => {
        if (!origins.includes(location.origin)) return null;
        try {
          const session = JSON.parse(localStorage.getItem(key));
          if (!session?.user?.id || !session?.access_token || !Number.isFinite(session.expires_at)) return null;
          if (session.expires_at * 1000 <= Date.now() + 5000) return { refreshing: true };
          return { userId: session.user.id, token: session.access_token, expiresAt: session.expires_at };
        } catch { return null; }
      },
    });
    return entry.result ?? null;
  } catch { return null; }
}

async function readSessionInBackground(origin) {
  let tabId;
  try {
    ({ id: tabId } = await chrome.tabs.create({ url: origin + '/', active: false }));
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const tab = await chrome.tabs.get(tabId);
      if (tab.status === 'complete' && adminOrigins.some(item => tab.url?.startsWith(item + '/'))) {
        const session = await readTabSession(tabId);
        if (!session?.refreshing) return session;
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    return null;
  } catch {
    return null;
  } finally {
    if (tabId != null) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (tab && !tab.active) await chrome.tabs.remove(tabId).catch(() => {});
    }
  }
}

async function findSession() {
  const tabs = await chrome.tabs.query({ url: adminPatterns });
  const valid = (await Promise.all(tabs.map(tab => readTabSession(tab.id)))).filter(session => session?.token);
  if (!valid.length && Date.now() >= retryInBackgroundAfter) {
    for (const origin of adminOrigins) {
      const session = await readSessionInBackground(origin);
      if (session) return session;
    }
    retryInBackgroundAfter = Date.now() + 15000;
  }
  if (!valid.length) throw loginRequired();
  if (new Set(valid.map(session => session.userId)).size > 1) {
    throw new Error('複数のアカウントでログインしています。登録に使う管理アプリのアカウントだけを開いてください。');
  }
  return valid.sort((left, right) => right.expiresAt - left.expiresAt)[0];
}

// 2026-12-12：拡張機能の版の報告に「誰のPCか」を付けるため、もう開いている管理アプリのタブのログインだけを読む
// （裏でタブを開いたりはしない。分からなければ null）。
export async function openAdminToken() {
  const tabs = await chrome.tabs.query({ url: adminPatterns });
  const valid = (await Promise.all(tabs.map(tab => readTabSession(tab.id)))).filter(session => session?.token);
  if (!valid.length || new Set(valid.map(session => session.userId)).size > 1) return null;
  return valid.sort((left, right) => right.expiresAt - left.expiresAt)[0].token;
}

function getSession() {
  sessionLookup ??= findSession().finally(() => { sessionLookup = undefined; });
  return sessionLookup;
}

async function request(path, session, options = {}) {
  let response;
  try {
    response = await fetch(API + path, {
      ...options,
      headers: {
        apikey: PUBLIC_KEY,
        Authorization: 'Bearer ' + session.token,
        'Accept-Profile': 'app',
        'Content-Profile': 'app',
        'Content-Type': 'application/json',
        ...options.headers,
      },
      signal: options.signal ?? AbortSignal.timeout(15000),
    });
  } catch { throw new Error('管理アプリとの通信に失敗しました。登録状況を確認してから再操作してください。'); }
  const data = await response.json().catch(() => null);
  if (response.status === 401) throw loginRequired();
  if (!response.ok || data === null) {
    if (data?.code === '23505') throw new Error('同じASINは登録済みです。商品リストを確認してください。');
    if (data?.message === '商品リストの管理者は自動で設定されます。') {
      throw new Error('別の管理者へ登録するには、管理アプリ側の更新が必要です。');
    }
    if (path === '/functions/v1/amazon-catalog-estimate' && typeof data?.error === 'string') {
      throw new Error(data.error);
    }
    if (response.status === 403) throw new Error('商品リストを登録できるアカウントでログインしてください。');
    throw new Error('管理アプリで処理できませんでした。登録状況を確認してから再操作してください。');
  }
  return data;
}

// 2026-12-21 拡張機能から在庫のAmazon出品価格を読む・変える（listing-price.js）。Edge関数のエラー文をそのまま出す。
export async function adminCall(path, options = {}) {
  const session = await getSession();
  let response;
  try {
    response = await fetch(API + path, {
      ...options,
      headers: {
        apikey: PUBLIC_KEY, Authorization: 'Bearer ' + session.token,
        'Accept-Profile': 'app', 'Content-Profile': 'app', 'Content-Type': 'application/json', ...options.headers,
      },
      signal: options.signal ?? AbortSignal.timeout(60000),
    });
  } catch { throw new Error('管理アプリとの通信に失敗しました。'); }
  const data = await response.json().catch(() => null);
  if (response.status === 401) throw loginRequired();
  if (!response.ok || data === null) {
    throw new Error(typeof data?.error === 'string' ? data.error : typeof data?.message === 'string' ? data.message : '管理アプリで処理できませんでした。');
  }
  return data;
}

// 2026-12-05 同じASINは管理者ごとに1件。ログインしている人（登録先）の商品リストの中だけで探す。
async function find(asin, session, ownerId) {
  if (!ownerId) throw new Error('登録先の管理者を確認できません。管理アプリにログインし直してください。');
  const params = new URLSearchParams({ asin: 'eq.' + asin, owner_staff_id: 'eq.' + ownerId, select: columns, limit: '1' });
  const rows = await request('/rest/v1/products?' + params, session);
  return rows[0] ?? null;
}

// 2026-11-25 通信削減：管理者一覧と自分の担当者は商品ページを開くたびに読まず、10分間使い回す（ログイン先が変われば読み直す）。
const reuseMs = 10 * 60 * 1000;
let ownersCache = null;
const makerCache = new Map();

async function catalogOwners(session) {
  if (ownersCache?.userId === session.userId && Date.now() - ownersCache.at < reuseMs) return ownersCache.scope;
  const profiles = new URLSearchParams({ select: 'staff_id', user_id: 'eq.' + session.userId, limit: '1' });
  const [owners, profile] = await Promise.all([
    request('/rest/v1/staff?select=id,code,name,display_name&role=eq.admin&is_active=eq.true&order=code', session),
    request('/rest/v1/profiles?' + profiles, session),
  ]);
  const current = owners.find(owner => owner.id === profile[0]?.staff_id);
  const original = owners.find(owner => owner.code === 'AA');
  // 2026-12-05 ユーザー指示：登録先と名前の表示は、同じChromeで管理アプリにログインしている人（操作している人）で決める。
  // ほかの管理者は選べない（登録はDBがログインしている管理者を自動で入れる）。管理者以外のログインは今までどおり長部一輝（AA）。
  const scope = { owners, defaultOwner: current ?? original, canChooseOwner: false };
  ownersCache = { userId: session.userId, at: Date.now(), scope };
  return scope;
}

// 以前ポップアップで選んだ管理者（preference）は使わず、いつもログインしている人にする。
function selectedOwner(scope) {
  return scope.defaultOwner;
}

export async function catalogOwnerPreference(preference, requestedId) {
  const session = await getSession();
  const scope = await catalogOwners(session);
  if (requestedId !== undefined && !scope.owners.some(owner =>
    owner.id === requestedId && (scope.canChooseOwner || owner.id === scope.defaultOwner?.id))) {
    throw new Error('登録できる管理者を選んでください。');
  }
  return {
    owners: scope.canChooseOwner ? scope.owners : scope.owners.filter(owner => owner.id === scope.defaultOwner?.id),
    ownerId: requestedId ?? selectedOwner(scope)?.id ?? '',
    userId: session.userId,
  };
}

const makerAliases = [
  ['Panasonic', 'パナソニック'], ['Sony', 'ソニー'], ['Sharp', 'シャープ'],
  ['Toshiba', '東芝'], ['Hitachi', '日立'], ['Makita', 'マキタ'], ['Canon', 'キヤノン', 'キャノン'],
];

const makerForms = value => value.normalize('NFKC').split(/[()]/).map(part => part.trim()).filter(Boolean);
const makerIdentity = value => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

async function lookupMaker(value, ownerId, session) {
  const forms = makerForms(value);
  const identities = new Set(forms.map(makerIdentity).filter(Boolean));
  for (const group of makerAliases) {
    if (group.some(name => identities.has(makerIdentity(name)))) {
      forms.push(...group);
      for (const name of group) identities.add(makerIdentity(name));
    }
  }
  const terms = [...new Set(forms.flatMap(form => form.match(/[\p{L}\p{N}]{2,40}/gu) ?? [])
    .map(term => term.toLowerCase()))].slice(0, 12);
  if (!terms.length) return '';
  const params = new URLSearchParams({
    select: 'maker,owner_staff_id', is_active: 'eq.true',
    or: '(' + terms.map(term => 'maker.ilike.*' + term + '*').join(',') + ')',
    order: 'maker,id', limit: '1000',
  });
  // 同じメーカー名の照会は10分間使い回す（商品ページを移るたびに同じ一覧を読まない）。
  const cacheKey = session.userId + '|' + params;
  const cached = makerCache.get(cacheKey);
  const rows = cached && Date.now() - cached.at < reuseMs ? cached.rows : await request('/rest/v1/products?' + params, session);
  if (rows !== cached?.rows) {
    if (makerCache.size > 50) makerCache.clear();
    makerCache.set(cacheKey, { at: Date.now(), rows });
  }
  const counts = new Map();
  for (const row of rows) {
    const parts = makerForms(row.maker ?? '').map(makerIdentity);
    if (!parts.length || !parts.every(part => identities.has(part))) continue;
    const count = counts.get(row.maker) ?? { parts: parts.length, total: 0, owner: 0 };
    count.total++;
    if (row.owner_staff_id === ownerId) count.owner++;
    counts.set(row.maker, count);
  }
  if (identities.has('panasonic') && counts.has('Panasonic')) return 'Panasonic';
  return [...counts].sort((a, b) => a[1].parts - b[1].parts || b[1].owner - a[1].owner ||
    b[1].total - a[1].total || a[0].length - b[0].length || a[0].localeCompare(b[0], 'ja'))[0]?.[0] ?? '';
}

// 同じ番号の通り（色違いの商品の行と、付属品・状態違いの通り）。
// 登録済みならその番号、未登録なら登録先の管理者の同じ型番を探す。読めないとき（古いDBなど）は通りなしで続ける。
async function catalogGroup(product, ownerId, model, session) {
  let rows = [];
  // 2026-11-25：品番は管理者ごとの通し番号（色違いも別の番号）。同じ管理者・同じ型番の商品を並べる。
  const owner = product?.owner_staff_id ?? ownerId;
  const exactModel = String(product?.model_no ?? model ?? '').trim();
  if (product && !exactModel) {
    rows = [product];
  } else if (owner && exactModel) {
    rows = await request('/rest/v1/products?' + new URLSearchParams({
      select: columns, owner_staff_id: 'eq.' + owner, is_active: 'eq.true',
      model_no: 'ilike.' + exactModel.replace(/[\\%_*]/g, '\\$&'), order: 'product_no,variant_no,id' }), session);
    if (product && Array.isArray(rows) && !rows.some(row => row.id === product.id)) rows = [product, ...rows];
  }
  if (!Array.isArray(rows) || !rows.length) return null;
  const ids = rows.map(row => row.id).filter(id => uuidPattern.test(id));
  const options = ids.length ? await request('/rest/v1/product_options?' + new URLSearchParams({
    select: optionColumns, product_id: 'in.(' + ids.join(',') + ')', is_active: 'eq.true', order: 'variant_no' }), session) : [];
  const items = [
    ...rows.map(row => ({ kind: 'product', ...row, label: row.variant_label })),
    ...(Array.isArray(options) ? options : []).map(option => {
      const owner = rows.find(row => row.id === option.product_id);
      return { kind: 'option', ...option, asin: owner?.asin, color: option.color ?? owner?.color, turnover: option.turnover ?? owner?.turnover, owner_staff_id: owner?.owner_staff_id, base_no: owner?.product_no };
    }),
  // 2026-12-22 通りにも自分の品番が付いた。商品も通りも品番の順に並べる。
  ].sort((a, b) => (a.product_no ?? a.base_no ?? 0) - (b.product_no ?? b.base_no ?? 0));
  return { productNo: rows[0].product_no, first: rows[0], items };
}

export async function catalogLookup(asin, preference, maker, model) {
  validateAsin(asin);
  const session = await getSession();
  const scope = await catalogOwners(session);
  const selected = selectedOwner(scope);
  const product = await find(asin, session, selected?.id);
  const group = await catalogGroup(product, selected?.id, model, session).catch(() => null);
  return {
    product,
    group,
    owners: scope.owners,
    ownerId: selected?.id ?? '',
    maker: !product && selected && maker ? await lookupMaker(maker, selected.id, session).catch(() => '') : '',
    canRegister: Boolean(selected && (scope.canChooseOwner || selected.id === scope.defaultOwner?.id)),
    userId: session.userId,
  };
}

function optionalChoice(value, allowed, label) {
  if (value && !allowed.includes(value)) throw new Error(label + 'を選び直してください。');
  return value || null;
}

function parseListPrice(value) {
  const priceText = String(value ?? '').trim();
  const price = priceText ? Number(priceText) : null;
  if (priceText && (!/^\d+$/.test(priceText) || !Number.isSafeInteger(price) || price > 2147483647)) {
    throw new Error('販売想定金額は0円以上の整数で入力してください。');
  }
  return price;
}

// 利益率（%）。空欄ならnull＝決まりの割合（1万円以下23%・5万円以下20%・5万円超は低回転20%／それ以外17%）。
function parseProfitRate(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (!/^\d{1,2}$/.test(text)) throw new Error('利益率は0〜99の整数（%）で入力してください。');
  return Number(text);
}

// 仕入れ目標金額 ＝ 振込想定金額 － 販売想定金額 × 利益率%（利益率は販売価格（販売想定金額）に対する割合（2026-11-29 ユーザー指定）。）。
// 5万円超の低回転を20%にしたのは 2026-12-04 ユーザー指定（DB の app.rule_profit_rate と同じ）。
export function targetCostFor(price, payout, profitRate, turnover = null) {
  const rate = profitRate ?? (payout <= 10000 ? 23 : payout <= 50000 ? 20 : turnover === '低' ? 20 : 17);
  return Math.max(0, payout - Math.round(price * rate / 100));
}

export function productRow(asin, input) {
  validateAsin(asin);
  const price = parseListPrice(input.list_price);
  const profitRate = parseProfitRate(input.target_profit_rate);
  const genre = optionalChoice(input.genre, PRODUCT_GENRES, 'ジャンル');
  return {
    asin,
    model_no: String(input.model_no ?? '').trim().slice(0, 160) || null,
    maker: String(input.maker ?? '').trim().slice(0, 160) || null,
    genre,
    turnover: optionalChoice(input.turnover, PRODUCT_TURNOVER, '回転'),
    list_price: price,
    target_profit_rate: profitRate,
    color: String(input.color ?? '').trim().slice(0, 40) || null,
    variant_label: String(input.variant_label ?? '').trim().slice(0, 80) || null,
    shipping_category: optionalChoice(input.shipping_category, PRODUCT_SHIPPING_CATEGORIES.map(option => option.value), 'サイズ区分'),
    // 2027-01-03 ユーザー指示：手入力でサイズ区分（ブルーレイ・モニター）を選んだ物は選んだ方で入札の区分を決める（DBの bid_kind）。
    // 人が選んだか（Amazonのカテゴリからの自動入力のままか）を残す。
    shipping_category_by_hand: input.shipping_category_by_hand === true,
    shipping_size: optionalChoice(input.shipping_size, PRODUCT_SHIPPING_SIZES, '配送サイズ'),
    note: noteOf(input.note),
    ...packageColumns(input.package_info),
  };
}

// 箱の大きさ・重さ（AmazonのAPI）。4つそろったときだけ保存し、区分（小型・標準・大型・特大型）はDBが決める。
export function packageColumns(info) {
  const [length, width, height] = info?.sidesMm ?? [];
  const values = [length, width, height, info?.weightG];
  if (!values.every(value => Number.isSafeInteger(value) && value > 0)) return {};
  return { package_length_mm: length, package_width_mm: width, package_height_mm: height, package_weight_g: info.weightG };
}

// 2026-12-07 メモ：前後の空白を除き、空なら null。500文字まで（DBの決まりと同じ）。
export function noteOf(value) {
  const text = String(value ?? '').trim();
  if (text.length > 500) throw new Error('メモは500文字までです。');
  return text || null;
}

// Amazonの手数料見積もり（Amazon2）から振込想定金額・仕入れ目標金額を出す。登録時と価格変更時で共通。
async function estimateAmounts(asin, price, session, profitRate = null, turnover = null) {
  const estimate = await request('/functions/v1/amazon-catalog-estimate', session, {
    method: 'POST',
    body: JSON.stringify({ asin, price }),
    signal: AbortSignal.timeout(48000),
  });
  if (!Number.isSafeInteger(estimate.payout) || estimate.payout < 0 || estimate.payout > price) {
    throw new Error('Amazonの手数料見積もりを確認できませんでした。');
  }
  return { payout_estimate: estimate.payout, target_cost: targetCostFor(price, estimate.payout, profitRate, turnover) };
}

// 登録前の商品の箱の大きさ。DBに頼むと、Amazonから読んで返ってくる（ふつう数秒）。電池の値も決めるので、25秒待っても無ければ分からないままにする。
async function amazonPackageSize(asin, session) {
  const deadline = Date.now() + 25000;
  for (;;) {
    const result = await request('/rest/v1/rpc/amazon_size_lookup', session, { method: 'POST', body: JSON.stringify({ p_asin: asin }) });
    if (result.done) return result;
    if (Date.now() >= deadline) return null;
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
}

// 2026-11-30 Amazonの商品ページ用：Amazon1・2の出品可否、相場（中古・非常に良い・FBAの中央値）、相場での振込想定。
export async function catalogInsight(asin) {
  validateAsin(asin);
  const session = await getSession();
  const [insight, size] = await Promise.all([
    request('/functions/v1/amazon-catalog-estimate', session, {
      method: 'POST',
      body: JSON.stringify({ asin, insight: true }),
      signal: AbortSignal.timeout(48000),
    }),
    // 2026-12-19 ユーザー指示：サイズ区分（箱の大きさ）もAmazonのAPIで読む。読めなくても相場などは出す。
    amazonPackageSize(asin, session).catch(() => null),
  ]);
  return { ...insight, packageSize: size?.packageSize ?? null, battery: size?.battery ?? null };
}

// 相場を手で直したときの振込想定（登録時と同じ見積もり）。
export async function catalogPayout(asin, price) {
  validateAsin(asin);
  const amount = parseListPrice(price);
  const estimate = await request('/functions/v1/amazon-catalog-estimate', await getSession(), {
    method: 'POST',
    body: JSON.stringify({ asin, price: amount }),
    signal: AbortSignal.timeout(48000),
  });
  if (!Number.isSafeInteger(estimate.payout) || estimate.payout < 0 || estimate.payout > amount) {
    throw new Error('Amazonの手数料見積もりを確認できませんでした。');
  }
  return { payout: estimate.payout };
}

export async function catalogRegister(asin, input, userId, ownerId, preference) {
  const row = productRow(asin, input);
  const battery = batteryInput(input.battery);
  const session = await getSession();
  if (session.userId !== userId) throw new Error('ログイン先が変わりました。商品ページを再読み込みしてください。');
  const scope = await catalogOwners(session);
  if (selectedOwner(scope)?.id !== ownerId) {
    throw new Error('登録先が変わりました。登録状況を確認してから追加してください。');
  }
  if (!scope.owners.some(owner => owner.id === ownerId)) throw new Error('登録先の管理者を選び直してください。');
  if (ownerId !== scope.defaultOwner?.id) {
    if (!scope.canChooseOwner) throw new Error('別の管理者を選ぶには管理者アカウントでログインしてください。');
    row.owner_staff_id = ownerId;
  }
  const existing = await find(asin, session, ownerId);
  if (existing) {
    // 登録済みのASIN：付属品・状態か色が違えば、その商品の通りとして追加する（色・回転も持つ。2026-11-30）。同じなら登録済み。
    const label = row.variant_label ?? '';
    const color = row.color ?? '';
    const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
    if (!existing.is_active || (!label && !color) || (same(label, existing.variant_label) && same(color, existing.color))) {
      return { product: existing, created: false };
    }
    const option = { product_id: existing.id, variant_no: 1, label, color: color || null, turnover: row.turnover ?? null,
      list_price: row.list_price, target_profit_rate: row.target_profit_rate, note: row.note };
    if (option.list_price !== null && option.list_price > 0) {
      Object.assign(option, await estimateAmounts(asin, option.list_price, session, option.target_profit_rate, option.turnover ?? existing.turnover ?? null));
    }
    const added = await request('/rest/v1/product_options?' + new URLSearchParams({ select: optionColumns }), session, {
      method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(option),
    });
    if (added[0]?.product_id !== existing.id) throw new Error('保存先を確認できません。商品ページを再読み込みしてください。');
    return { product: existing, created: false, option: added[0] };
  }
  if (row.list_price !== null && row.list_price > 0) {
    Object.assign(row, await estimateAmounts(asin, row.list_price, session, row.target_profit_rate, row.turnover ?? null));
  }
  if (battery) await request('/rest/v1/rpc/set_amazon_battery', session, { method: 'POST', body: JSON.stringify({ p_asin: asin, ...battery }) });
  const params = new URLSearchParams({ select: columns });
  const rows = await request('/rest/v1/products?' + params, session, {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(row),
  });
  if (rows[0]?.asin !== asin || !rows[0].id || rows[0].owner_staff_id !== ownerId) {
    throw new Error('保存先を確認できません。商品ページを再読み込みしてください。');
  }
  // 2026-11-30 品番を手で変えたときは、登録したあとでその番号へ移す（間の商品は1つずつずれる）。
  const wanted = Number(input.product_no);
  if (String(input.product_no ?? '').trim() !== '' && Number.isSafeInteger(wanted) && wanted >= 1 && wanted !== rows[0].product_no) {
    rows[0].product_no = await request('/rest/v1/rpc/move_product_catalog_number', session, {
      method: 'POST', body: JSON.stringify({ p_product_id: rows[0].id, p_to: wanted }),
    });
  }
  return { product: rows[0], created: true };
}

// 2026-12-22 変更の欄で直した項目（変えた欄だけ）を、DBに入れる形に整える。決まった選択肢以外は受け付けない。
const textOrNull = (value, max, label) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (text.length > max) throw new Error(label + 'は' + max + '文字までで入れてください。');
  return text || null;
};
export function productChanges(changes) {
  if (!changes || typeof changes !== 'object') return {};
  const out = {};
  // 入札計算ツールで要る項目（メーカー・ジャンル・サイズ区分・回転）は空にできない（Codex指摘）。
  for (const [name, label] of [['maker', 'メーカー'], ['genre', 'ジャンル'], ['shipping_category', 'サイズ区分'], ['turnover', '回転']]) {
    if (name in changes && !String(changes[name] ?? '').trim()) throw new Error(label + 'を入れてください。');
  }
  if ('maker' in changes) out.maker = textOrNull(changes.maker, 160, 'メーカー');
  if ('genre' in changes) out.genre = optionalChoice(changes.genre || '', PRODUCT_GENRES, 'ジャンル');
  if ('shipping_category' in changes) {
    out.shipping_category = optionalChoice(changes.shipping_category || '', PRODUCT_SHIPPING_CATEGORIES.map(option => option.value), 'サイズ区分');
    out.shipping_category_by_hand = true;  // 2027-01-03 登録済みの商品でサイズ区分を変えた＝人が選んだ
    if (changes.shipping_size) out.shipping_size = optionalChoice(changes.shipping_size, PRODUCT_SHIPPING_SIZES, '配送サイズ');
  }
  if ('variant_label' in changes) out.variant_label = textOrNull(changes.variant_label, 80, '付属品・状態');
  if ('color' in changes) out.color = textOrNull(changes.color, 40, '色');
  if ('turnover' in changes) out.turnover = optionalChoice(changes.turnover || '', PRODUCT_TURNOVER, '回転');
  return out;
}
export function optionChanges(changes) {
  if (!changes || typeof changes !== 'object') return {};
  const out = {};
  if ('variant_label' in changes) out.label = String(changes.variant_label ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if ('color' in changes) out.color = textOrNull(changes.color, 40, '色');
  if ('turnover' in changes && !String(changes.turnover ?? '').trim()) throw new Error('回転を入れてください。');
  if ('turnover' in changes) out.turnover = optionalChoice(changes.turnover || '', PRODUCT_TURNOVER, '回転');
  if ('note' in changes) out.note = noteOf(changes.note);
  return out;
}

// 画面から来た回転は 高・中・低 のどれかだけ使う（それ以外は未設定と同じ）。
const turnoverOf = value => ['高', '中', '低'].includes(value) ? value : null;

export async function updateCatalogPrice(asin, { id, userId, previousPrice, price, previousRate = null, rate, payout = null, turnover = null, note, previousModel = null, model, changes = null }) {
  validateAsin(asin);
  // 2026-12-22 ユーザー指示：変更の欄で、メーカー・ジャンル・サイズ区分・付属品・状態・色・回転も直せる（変えた欄だけ来る）。
  const extra = productChanges(changes);
  if ('turnover' in extra) turnover = extra.turnover;
  // 2026-12-22 ユーザー指示：変更の行で型番も直せる。変えたときだけ送る（空にはしない）。
  const modelText = typeof model === 'string' ? model.replace(/\s+/g, ' ').trim() : null;
  if (modelText !== null && !modelText) throw new Error('型番を入れてください。');
  if (modelText !== null && modelText.length > 160) throw new Error('型番は160文字までで入れてください。');
  const modelChanged = modelText !== null && modelText !== String(previousModel ?? '').trim();
  const listPrice = parseListPrice(price);
  const profitRate = parseProfitRate(rate);
  const priceChanged = listPrice !== null && listPrice > 0 && listPrice !== previousPrice;
  const session = await getSession();
  if (session.userId !== userId) throw new Error('ログイン先が変わりました。登録状況を確認してください。');
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ||
    (previousPrice !== null && !Number.isSafeInteger(previousPrice))) {
    throw new Error('登録状況を確認してから保存してください。');
  }
  const params = new URLSearchParams({
    select: columns, id: 'eq.' + id, asin: 'eq.' + asin, is_active: 'eq.true',
    list_price: previousPrice === null ? 'is.null' : 'eq.' + previousPrice,
    target_profit_rate: previousRate === null ? 'is.null' : 'eq.' + previousRate,
  });
  const rows = await request('/rest/v1/products?' + params, session, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      list_price: listPrice,
      target_profit_rate: profitRate,
      // 2026-12-07 メモも「変更」で一緒に保存する（古い画面から来てメモが無いときは触らない）。
      ...(typeof note === 'string' ? { note: noteOf(note) } : {}),
      ...(modelChanged ? { model_no: modelText } : {}),
      ...extra,
      // 価格を変えた時だけAPIで計算し直す（同じ価格・空欄・0円なら振込はそのまま）。
      // 利益率だけ変えた時は、今の振込想定金額から仕入れ目標金額を計算し直す。
      ...(priceChanged ? await estimateAmounts(asin, listPrice, session, profitRate, turnoverOf(turnover))
        : (profitRate !== previousRate || 'turnover' in extra) && Number.isSafeInteger(payout) && Number.isSafeInteger(listPrice) ? { target_cost: targetCostFor(listPrice, payout, profitRate, turnoverOf(turnover)) } : {}),
    }),
  });
  if (rows.length !== 1 || rows[0].id !== id || rows[0].list_price !== listPrice) {
    throw new Error('商品リストが変更されたか、編集権限がありません。登録状況を確認してください。');
  }
  return rows[0];
}

// 付属品・状態の通りの販売想定金額・利益率を保存する（商品の行と同じ計算）。
export async function updateOptionPrice(asin, { id, userId, previousPrice, price, previousRate = null, rate, payout = null, turnover = null, changes = null }) {
  validateAsin(asin);
  // 2026-12-22 通りの付属品・状態・色・回転・メモも「変更」で直せる（変えた欄だけ来る）。
  const extra = optionChanges(changes);
  if ('turnover' in extra && extra.turnover) turnover = extra.turnover;
  const listPrice = parseListPrice(price);
  const profitRate = parseProfitRate(rate);
  const priceChanged = listPrice !== null && listPrice > 0 && listPrice !== previousPrice;
  const session = await getSession();
  if (session.userId !== userId) throw new Error('ログイン先が変わりました。登録状況を確認してください。');
  if (typeof id !== 'string' || !uuidPattern.test(id) || (previousPrice !== null && !Number.isSafeInteger(previousPrice))) {
    throw new Error('登録状況を確認してから保存してください。');
  }
  const params = new URLSearchParams({
    select: optionColumns, id: 'eq.' + id, is_active: 'eq.true',
    list_price: previousPrice === null ? 'is.null' : 'eq.' + previousPrice,
    target_profit_rate: previousRate === null ? 'is.null' : 'eq.' + previousRate,
  });
  const rows = await request('/rest/v1/product_options?' + params, session, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      list_price: listPrice,
      target_profit_rate: profitRate,
      ...extra,
      ...(priceChanged ? await estimateAmounts(asin, listPrice, session, profitRate, turnoverOf(turnover))
        : (profitRate !== previousRate || 'turnover' in extra) && Number.isSafeInteger(payout) && Number.isSafeInteger(listPrice) ? { target_cost: targetCostFor(listPrice, payout, profitRate, turnoverOf(turnover)) } : {}),
    }),
  });
  if (rows.length !== 1 || rows[0].id !== id) throw new Error('商品リストが変更されたか、編集権限がありません。登録状況を確認してください。');
  return rows[0];
}

// 2026-11-30 登録したら付く品番（DBの決まりと同じ）を、登録前に出す。
export async function catalogNumberPreview(ownerId, model, maker) {
  if (typeof ownerId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(ownerId)) throw new Error('登録先の管理者を選んでください。');
  return request('/rest/v1/rpc/preview_product_catalog_number', await getSession(), {
    method: 'POST',
    body: JSON.stringify({ p_owner: ownerId, p_model_no: String(model ?? '').trim() || null, p_maker: String(maker ?? '').trim() || null }),
  });
}

// 2026-12-22 通りを追加したら付く品番（DBの決まりと同じ：同じ型番の最後の次）を、追加の前に出す。
export async function catalogOptionNumberPreview(productId) {
  if (!uuidPattern.test(String(productId ?? ''))) throw new Error('登録状況を確認してください。');
  return request('/rest/v1/rpc/preview_product_option_number', await getSession(), {
    method: 'POST', body: JSON.stringify({ p_product_id: productId }),
  });
}

// 2026-12-22 通りの品番を指定の番号へ移す（間の番号は1つずつずれる）。移した後の番号を返す。
export async function moveOptionNumber({ id, userId, to }) {
  const session = await getSession();
  if (session.userId !== userId) throw new Error('ログイン先が変わりました。登録状況を確認してください。');
  if (!uuidPattern.test(String(id ?? ''))) throw new Error('登録状況を確認してから変更してください。');
  if (!Number.isSafeInteger(to) || to < 1) throw new Error('品番は1以上の数字で入れてください。');
  return request('/rest/v1/rpc/move_option_catalog_number', session, {
    method: 'POST', body: JSON.stringify({ p_option_id: id, p_to: to }),
  });
}

// 2026-11-30 登録済みの商品の品番を指定の番号へ移す（間の商品は1つずつずれる）。移した後の番号を返す。
export async function moveCatalogNumber(asin, { id, userId, to }) {
  validateAsin(asin);
  const session = await getSession();
  if (session.userId !== userId) throw new Error('ログイン先が変わりました。登録状況を確認してください。');
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) throw new Error('登録状況を確認してから変更してください。');
  if (!Number.isSafeInteger(to) || to < 1) throw new Error('品番は1以上の数字で入れてください。');
  return request('/rest/v1/rpc/move_product_catalog_number', session, {
    method: 'POST', body: JSON.stringify({ p_product_id: id, p_to: to }),
  });
}
