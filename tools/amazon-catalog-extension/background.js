import { asinFromUrl, readAmazonProduct } from './amazon.js';
import { adminCall, catalogInsight, draftFillAddress, openAdminToken, catalogLookup, catalogNumberPreview, catalogOwnerPreference, catalogPayout, catalogRegister, moveCatalogNumber, moveOptionNumber, catalogOptionNumberPreview, sharedKeepaKey, updateCatalogPrice, updateOptionPrice, validateAsin } from './catalog.js';
import { lookupKeepa } from './keepa.js';
import { listingItems, listingMarket, listingPrices, writeListingPrice } from './listing-price.js';
import { bidStock } from './bid-stock.js';
import { API, PUBLIC_KEY } from './public-config.js';
import { filesReady } from './update-files.js';

const storage = chrome.storage.local;
const restrictedStorage = storage.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
const updateAlarm = 'local-build-update';
const amazonPages = ['https://www.amazon.co.jp/*', 'https://amazon.co.jp/*'];
let keepaQueue = Promise.resolve();
// 処理中の依頼（開始時刻）。通信が終わらずに残っても、新しい版への切り替えを止め続けないようにする（2026-12-07 Macで0.1.63のまま止まった件）。
const pending = new Map();
let nextRequestId = 0;
// 登録など普通の処理は長くても数十秒。10分を超えて残っているものは終わらなかったと見なす（Codex指摘で3分→10分）。
const STUCK_MS = 10 * 60 * 1000;

function busy(now = Date.now()) {
  for (const started of pending.values()) {
    if (now - started < STUCK_MS) return true;
  }
  return false;
}

// 2026-12-22 ユーザー指示：入力している途中に新しい版へ切り替わると、パネルが入れ直されて打った内容が消えたり書き換わったりする。
// パネルで最後に打ってから30分は切り替えを待つ（タブごとに記録。タブを閉じれば外す）。30分打たなければ切り替える。
const TYPING_HOLD_MS = 30 * 60 * 1000;
// タブごとに別のキー（typing:<タブ番号>）に残す。1つの一覧を読み書きすると、タブを閉じた処理と入力の記録が重なったとき
// 新しい記録まで消えることがあるため（Codex指摘）。chrome.storage.session は service worker が止まっても残る。
const TYPING_PREFIX = 'typing:';
async function typingRecords() {
  const saved = await chrome.storage.session.get(null).catch(() => ({}));
  return Object.entries(saved ?? {}).filter(([key]) => key.startsWith(TYPING_PREFIX));
}
async function typingHold(now = Date.now()) {
  for (const [key, at] of await typingRecords()) {
    if (!(Number.isFinite(at) && at <= now && now - at < TYPING_HOLD_MS)) continue;
    // 閉じたタブの記録が残っていたら外す（閉じた処理と入力の記録が重なったとき。Codex指摘）。
    const open = await chrome.tabs.get(Number(key.slice(TYPING_PREFIX.length))).then(() => true, () => false);
    if (open) return true;
    await chrome.storage.session.remove(key).catch(() => {});
  }
  return false;
}
async function markTyping(tabId, now = Date.now()) {
  if (!Number.isInteger(tabId)) return;
  const key = TYPING_PREFIX + tabId;
  await chrome.storage.session.set({ [key]: now }).catch(() => {});
  // 30分より古い記録（ほかのタブ）を片づける。自分のキーは触らない。
  const stale = (await typingRecords()).filter(([other, at]) => other !== key && (!Number.isFinite(at) || now - at >= TYPING_HOLD_MS)).map(([other]) => other);
  if (stale.length) await chrome.storage.session.remove(stale).catch(() => {});
}
chrome.tabs.onRemoved.addListener(tabId => {
  void chrome.storage.session.remove(TYPING_PREFIX + tabId).catch(() => {});
});

// 2026-12-12：OneDriveはファイルを順番どおりに届けない。Macで manifest.json（新しい版の番号）だけが先に届き、
// yahoo-address-fill.js が4分遅れたため、古い中身のまま読み込み直して「新しい版」になっていた。
// 配置するときに全部のファイルの指紋（SHA-256）の一覧 build-files.json を作り、一覧の版が新しい版と同じで、
// しかも全部のファイルが一覧どおりに届いたのを確かめてから読み込み直す。
// 一覧が届かないまま30分たったら、今までどおり読み込み直す（止まり続けないように）。その場合は「揃っていない」印を残し、
// あとで全部揃ったのを確かめたら、もう一度読み込み直す。
const WAIT_LIMIT_MS = 30 * 60 * 1000;

// 2026-12-12 ユーザー指示：どのPCで・どの版で動いているかを管理アプリに知らせる（石嶋さんのPCなど、中を見られないPCの確認用）。
// このPCのChromeに初回だけ作る番号（installId）で区別する。新しいPCに入れれば、自動で管理アプリの一覧に加わる。
// 版・結果が変わったときはすぐ、同じなら1時間に1回だけ送る。失敗しても何も止めない。
const REPORT_EVERY_MS = 60 * 60 * 1000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function reportInstall(state) {
  const saved = await storage.get(['installId', 'lastInstallReport']);
  let installId = saved.installId;
  if (typeof installId !== 'string' || !UUID_PATTERN.test(installId)) {
    installId = crypto.randomUUID();
    await storage.set({ installId });
  }
  // 管理アプリのタブが開いてログインが分かるようになったら、1時間待たずにすぐ送る（誰のPCかを早く記録する）
  const token = await openAdminToken().catch(() => null);
  const key = [state.running, state.result, state.files ?? '', token ? 'login' : ''].join('|');
  const last = saved.lastInstallReport;
  if (last?.key === key && Date.now() - last.at < REPORT_EVERY_MS) return;
  const response = await fetch(API + '/functions/v1/extension-report', {
    method: 'POST',
    headers: { apikey: PUBLIC_KEY, 'Content-Type': 'application/json', ...(token ? { 'x-user-token': token } : {}) },
    body: JSON.stringify({
      installId, extension: 'amazon-catalog', version: state.running,
      result: String(state.result ?? '').slice(0, 120), files: state.files ? String(state.files).slice(0, 120) : null,
      platform: String(navigator.userAgentData?.platform || '').slice(0, 40),
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (response.ok) await storage.set({ lastInstallReport: { key, at: Date.now() } });
}

async function checkLocalUpdate() {
  const current = chrome.runtime.getManifest().version;
  let found = null;
  let result = 'same';
  let ready = null;
  let typing = false;
  const { localUpdateWait: wait = null, localUpdateIncomplete: incomplete = null } = await storage.get(['localUpdateWait', 'localUpdateIncomplete']).catch(() => ({}));
  let nextWait = null;
  let nextIncomplete = incomplete === current ? current : null;
  try {
    const response = await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' });
    if (!response.ok) throw new Error('manifest.json を読めません（' + response.status + '）');
    const manifest = await response.json();
    found = manifest.version;
    if (typeof found !== 'string' || !/^\d+(\.\d+){0,3}$/.test(found)) throw new Error('版の数字を読めません');
    if (found !== current) {
      ready = await filesReady(found, undefined, manifest);
      if (ready === 'ok') result = 'reloading';
      else {
        const since = wait?.version === found && Number.isFinite(wait.at) ? wait.at : Date.now();
        nextWait = { version: found, at: since };
        if (Date.now() - since >= WAIT_LIMIT_MS) { result = 'reloading'; nextIncomplete = found; }
        else result = 'waiting-files';
      }
    } else if (nextIncomplete) {
      // 前回、揃わないまま読み込み直した版：全部揃ったら、もう一度読み込み直す
      ready = await filesReady(current, undefined, manifest);
      if (ready === 'ok') { result = 'reloading'; nextIncomplete = null; }
    }
    if (result === 'reloading' && busy()) result = 'waiting';
    if (result === 'reloading' && await typingHold()) { result = 'waiting'; typing = true; }
  } catch (error) {
    result = 'error: ' + (error?.message || error);
    nextWait = wait;
  }
  if (result === 'reloading') nextWait = null;
  // 最後に確かめた時刻と結果を残す（ボタンの画面に出す）
  await storage.set({ localUpdateCheck: { at: Date.now(), running: current, found, result, files: ready, pending: pending.size, typing }, localUpdateWait: nextWait, localUpdateIncomplete: nextIncomplete }).catch(() => {});
  if (result !== 'reloading') {
    // 待たずに送る（通信が遅くても更新の確認を遅らせない。Codex指摘）
    void reportInstall({ running: current, result, files: ready }).catch(() => {});
    return;
  }
  const typingNow = await typingHold();
  if (busy() || typingNow) {
    // 保存している間に新しい処理が始まっていたら、今回は切り替えず「待機中」に直しておく（Codex指摘）
    await storage.set({ localUpdateCheck: { at: Date.now(), running: current, found, result: 'waiting', files: ready, pending: pending.size, typing: typingNow } }).catch(() => {});
    return;
  }
  chrome.runtime.reload();
}

async function scheduleLocalUpdate() {
  if (!(await chrome.alarms.get(updateAlarm))) {
    await chrome.alarms.create(updateAlarm, { periodInMinutes: 1 });
  }
  await checkLocalUpdate();
}

async function restoreAmazonPanels() {
  const tabs = await chrome.tabs.query({ url: amazonPages });
  await Promise.allSettled(tabs.filter(tab => tab.id != null && asinFromUrl(tab.url)).map(tab =>
    chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] })));
}

// 拡張機能が起きるたびに、確認の時計（アラーム）があるか確かめ、なければ作る
void chrome.alarms.get(updateAlarm).then(alarm => alarm || chrome.alarms.create(updateAlarm, { periodInMinutes: 1 })).catch(console.error);

chrome.runtime.onStartup.addListener(() => void scheduleLocalUpdate().catch(console.error));
chrome.runtime.onInstalled.addListener(({ reason }) => {
  void scheduleLocalUpdate().catch(console.error);
  if (reason === 'update') void restoreAmazonPanels().catch(console.error);
});
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === updateAlarm) {
    void checkLocalUpdate().catch(console.error);
    void flushPurchasePayments().catch(() => {});
  }
});

function serializeKeepa(run) {
  const result = keepaQueue.then(run);
  keepaQueue = result.catch(() => {});
  return result;
}

async function amazonProduct(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const asin = asinFromUrl(tab.url);
  if (!asin) throw new Error('Amazon.co.jpの商品ページで拡張機能を開いてください。');
  const [entry] = await chrome.scripting.executeScript({
    target: { tabId }, func: readAmazonProduct, args: [asin],
  });
  if (!entry?.result) throw new Error('Amazonの商品情報を読み取れませんでした。ページを更新してください。');
  validateAsin(entry.result.asin);
  return entry.result;
}

async function verifySelection(tabId, asin) {
  const current = await amazonProduct(tabId);
  if (current.asin !== asin) throw new Error('選択中の商品が変わりました。拡張機能を開き直してください。');
  return current;
}

// 2026-12-21 ユーザー指示「支払い方法ってサイトごとで読めないかな」「作って」：購入手続きの画面で読んだ支払い方法を
// いったんこのChromeに貯め、もう開いている管理アプリのタブのログインで送る（裏でタブは開かない）。送れなければ1分ごとに送り直す。
const PAYMENT_QUEUE = 'purchasePaymentQueue';
const PAYMENT_KEEP_MS = 14 * 24 * 60 * 60 * 1000;
let paymentFlush = null;
// 支払い方法と組の控えは同時に届くので、順番待ちの書きかえは1つずつ行う（後の方が先の分を消さない）
let paymentQueueTurn = Promise.resolve();
function updatePaymentQueue(change) {
  const run = paymentQueueTurn.then(async () => {
    const { [PAYMENT_QUEUE]: queue = {} } = await storage.get(PAYMENT_QUEUE);
    change(queue);
    await storage.set({ [PAYMENT_QUEUE]: queue });
  });
  paymentQueueTurn = run.catch(() => {});
  return run;
}
function paymentPageOk(page, message) {
  const path = page.pathname.replace(/\/$/, '');
  if (message.marketplace === 'メルカリ') return page.origin === 'https://jp.mercari.com' && path === '/purchase/' + message.itemId;
  if (message.marketplace === 'ヤフフリ') return page.origin === 'https://paypayfleamarket-sec.yahoo.co.jp' && path === '/item/' + message.itemId + '/order';
  // Yahoo!ショッピングの注文詳細は、URLに注文番号が無い（番号は画面から読む）
  if (message.marketplace === 'Yahoo！ショッピング') return page.origin === 'https://odhistory.shopping.yahoo.co.jp' && path === '/order-history/details' && /^[a-z0-9][a-z0-9_-]{0,48}-[0-9]{4,15}$/.test(message.itemId);
  // まとめて取引は、代表の商品（bundleOf）の支払い画面から、同じ組の商品の分も送る
  if (message.marketplace === 'ヤフオク') return (page.origin === 'https://buy.auctions.yahoo.co.jp' && ['/order/review', '/order/status'].includes(path) && page.searchParams.get('auctionId') === message.itemId) ||
    (page.origin === 'https://contact.auctions.yahoo.co.jp' && path === '/buyer/payment/input' && page.searchParams.get('aid') === (message.bundleOf ?? message.itemId));
  return false;
}
async function queuePurchasePayment(message, sender) {
  let page; try { page = new URL(sender.tab?.url || sender.url); } catch { throw new Error('画面を確認できません。'); }
  const valid = sender.id === chrome.runtime.id && Boolean(sender.tab?.id) &&
    typeof message.itemId === 'string' && /^[A-Za-z0-9_-]{4,64}$/.test(message.itemId) &&
    ['card', 'balance', 'other'].includes(message.method) &&
    (message.method === 'card' ? /^[0-9]{4}$/.test(message.last4 || '') : message.last4 == null) &&
    typeof message.label === 'string' && message.label.trim().length > 0 && message.label.length <= 80 &&
    paymentPageOk(page, message);
  if (!valid) throw new Error('購入手続きの画面から送ってください。');
  // 買ったあとの画面の控えは、支払い日として使わない印を付けて別に送る（まだ送れていない支払い画面の控えを消さない）
  const after = ['/order/status', '/order-history/details'].includes(page.pathname.replace(/\/$/, ''));
  await updatePaymentQueue(queue => {
    queue[message.marketplace + ':' + message.itemId + (after ? ':after' : '')] = {
      marketplace: message.marketplace, itemId: message.itemId, method: message.method,
      last4: message.method === 'card' ? message.last4 : null, label: message.label.trim(), at: Date.now(), after,
    };
  });
  void flushPurchasePayments().catch(() => {});
  return { queued: true };
}
// 2026-12-29：ヤフオクのまとめて取引の組。支払い方法と同じ順番待ちに貯めて送る（送れなければ1分ごとに送り直す）。
async function queuePurchaseBundle(message, sender) {
  let page; try { page = new URL(sender.tab?.url || sender.url); } catch { throw new Error('画面を確認できません。'); }
  const id = value => typeof value === 'string' && /^(?:[a-z][0-9]{6,12}|[0-9]{10})$/.test(value);
  const valid = sender.id === chrome.runtime.id && Boolean(sender.tab?.id) && message.marketplace === 'ヤフオク' && id(message.itemId) &&
    Array.isArray(message.members) && message.members.length > 0 && message.members.length < 30 && message.members.every(id) && !message.members.includes(message.itemId) &&
    page.origin === 'https://contact.auctions.yahoo.co.jp' && page.pathname.replace(/\/$/, '') === '/buyer/payment/input' && page.searchParams.get('aid') === message.itemId;
  if (!valid) throw new Error('購入手続きの画面から送ってください。');
  await updatePaymentQueue(queue => {
    queue['bundle:' + message.itemId] = { marketplace: message.marketplace, itemId: message.itemId, bundle: [message.itemId, ...message.members], at: Date.now() };
  });
  void flushPurchasePayments().catch(() => {});
  return { queued: true };
}
async function flushPurchasePayments() {
  paymentFlush ??= (async () => {
    const { [PAYMENT_QUEUE]: queue = {} } = await storage.get(PAYMENT_QUEUE);
    const keys = Object.keys(queue);
    if (!keys.length) return;
    const token = await openAdminToken().catch(() => null);
    const sent = [];
    for (const key of keys) {
      const row = queue[key];
      if (!(Date.now() - row.at < PAYMENT_KEEP_MS)) { sent.push(key); continue; }
      if (!token) continue;
      const response = await fetch(API + '/rest/v1/rpc/' + (row.bundle ? 'record_purchase_bundle' : 'record_purchase_payment'), {
        method: 'POST',
        headers: { apikey: PUBLIC_KEY, Authorization: 'Bearer ' + token, 'Content-Profile': 'app', 'Accept-Profile': 'app', 'Content-Type': 'application/json' },
        body: JSON.stringify(row.bundle ? { p_marketplace: row.marketplace, p_bundle_key: row.itemId, p_item_ids: row.bundle }
          : { p_marketplace: row.marketplace, p_item_id: row.itemId, p_method: row.method, p_last4: row.last4, p_label: row.label, ...(row.after ? { p_after_purchase: true } : {}) }),
        signal: AbortSignal.timeout(15000),
      }).catch(() => null);
      if (!response) break;
      // 400番台（形が合わない・権限が無い）は送り直しても同じなので捨てる。401（ログイン切れ）と500番台は残して送り直す
      if (response.ok || (response.status >= 400 && response.status < 500 && response.status !== 401)) sent.push(key);
      else break;
    }
    if (!sent.length) return;
    // 送っている間に同じ商品が読み直されていたら、新しい方は残す
    await updatePaymentQueue(latest => { for (const key of sent) if (latest[key]?.at === queue[key]?.at) delete latest[key]; });
  })().finally(() => { paymentFlush = null; });
  return paymentFlush;
}

async function handle(message, sender) {
  await restrictedStorage;
  if (message?.type === 'purchase-payment') return queuePurchasePayment(message, sender);
  if (message?.type === 'purchase-bundle') return queuePurchaseBundle(message, sender);
  if (message?.type === 'fm:draftFillAddress') {
    // 送れるのは、そのオークションの購入手続き（取引ナビ）かストアのお届け先の画面からだけ。
    let page; try { page = new URL(sender.tab?.url || sender.url); } catch { throw new Error('画面を確認できません。'); }
    const path = page.pathname.replace(/\/$/, '');
    const okPage = sender.id === chrome.runtime.id && Boolean(sender.tab?.id) && (
      (page.origin === 'https://contact.auctions.yahoo.co.jp' && (path === '/buyer/payment/input' || path === '/buyer/edit') && page.searchParams.get('aid') === message.aid) ||
      (page.origin === 'https://buy.auctions.yahoo.co.jp' && path === '/order/change/ship-address' && page.searchParams.get('auctionId') === message.aid));
    if (!okPage) throw new Error('購入手続きの画面から開いてください。');
    return draftFillAddress(message.draftId, message.aid);
  }
  if (message?.type === 'bid-stock') {
    // 2026-12-11：ヤフオクの出品ページの入札の帯から、Amazonの在庫と上限を聞く（読むだけ）。
    let page; try { page = new URL(sender.tab?.url || sender.url); } catch { throw new Error('画面を確認できません。'); }
    const okPage = sender.id === chrome.runtime.id && Boolean(sender.tab?.id) &&
      page.origin === 'https://auctions.yahoo.co.jp' && page.pathname.startsWith('/jp/auction/');
    if (!okPage) throw new Error('ヤフオクの出品ページから開いてください。');
    return bidStock(String(message.model ?? '').slice(0, 40), API, PUBLIC_KEY);
  }
  if (sender.url === chrome.runtime.getURL('options.html')) {
    if (message.type === 'settings') {
      return { configured: Boolean((await storage.get('keepaKey')).keepaKey) };
    }
    if (message.type === 'set-key') {
      return serializeKeepa(async () => {
        const key = String(message.key ?? '').trim();
        if (key && !/^[A-Za-z0-9_-]{20,128}$/.test(key)) throw new Error('KeepaのAPIキーを確認してください。');
        if (key) await storage.set({ keepaKey: key });
        else await storage.remove('keepaKey');
        await storage.remove('keepaQuota');
        return { configured: Boolean(key) };
      });
    }
  }
  const popup = sender.url === chrome.runtime.getURL('popup.html');
  const panel = sender.id === chrome.runtime.id && sender.frameId === 0 && Boolean(asinFromUrl(sender.url));
  if (popup && ['owner-options', 'set-owner'].includes(message.type)) {
    const { catalogOwner } = await storage.get('catalogOwner');
    const selected = await catalogOwnerPreference(catalogOwner, message.type === 'set-owner' ? message.ownerId : undefined);
    if (message.type === 'set-owner') {
      await storage.set({ catalogOwner: { userId: selected.userId, ownerId: selected.ownerId } });
      const tabs = await chrome.tabs.query({ url: amazonPages });
      await Promise.allSettled(tabs.filter(tab => tab.id != null).map(tab =>
        chrome.tabs.sendMessage(tab.id, { type: 'catalog-owner-changed' })));
    }
    return selected;
  }
  if (!panel) throw new Error('Amazonの商品ページで実行してください。');
  if (message.type === 'panel-layout') return storage.get(['panelSide', 'panelPosition']);
  if (message.type === 'set-panel-position' && Number.isFinite(message.position?.x) && Number.isFinite(message.position?.y)) {
    const { x, y } = message.position;
    await storage.set({ panelPosition: { x, y } });
    return;
  }
  if (message.type === 'open-options') return chrome.runtime.openOptionsPage();
  const tabId = sender.tab?.id;
  if (message.type === 'panel-typing') return markTyping(tabId);
  if (message.type === 'read-page') return amazonProduct(tabId);
  if (message.type === 'catalog-lookup') {
    const current = await verifySelection(tabId, message.asin);
    return catalogLookup(message.asin, (await storage.get('catalogOwner')).catalogOwner, current.maker, current.model);
  }
  if (message.type === 'keepa-lookup') {
    await verifySelection(tabId, message.asin);
    return serializeKeepa(() => lookupKeepa(message.asin, storage, fetch, Date.now, sharedKeepaKey));
  }
  if (message.type === 'catalog-insight') {
    await verifySelection(tabId, message.asin);
    return catalogInsight(message.asin);
  }
  if (message.type === 'catalog-payout') {
    await verifySelection(tabId, message.asin);
    return catalogPayout(message.asin, message.price);
  }
  if (message.type === 'catalog-move-number') {
    await verifySelection(tabId, message.pageAsin ?? message.asin);
    return moveCatalogNumber(message.asin, message);
  }
  if (message.type === 'catalog-option-number-preview') {
    await verifySelection(tabId, message.pageAsin ?? message.asin);
    return catalogOptionNumberPreview(message.productId);
  }
  if (message.type === 'catalog-move-option-number') {
    await verifySelection(tabId, message.pageAsin ?? message.asin);
    return moveOptionNumber(message);
  }
  if (message.type === 'catalog-number-preview') {
    await verifySelection(tabId, message.asin);
    return catalogNumberPreview(message.ownerId, message.model, message.maker);
  }
  if (message.type === 'catalog-register') {
    await verifySelection(tabId, message.asin);
    return catalogRegister(message.asin, message.product, message.userId, message.ownerId,
      (await storage.get('catalogOwner')).catalogOwner);
  }
  if (message.type === 'catalog-update-price') {
    // 2026-12-22 同じ型番の別のASIN（一覧の1件）も、このページから直せる。確かめるのは開いているページのASIN。
    await verifySelection(tabId, message.pageAsin ?? message.asin);
    return updateCatalogPrice(message.asin, message);
  }
  // 2026-12-21 ユーザー指示：Amazonの商品ページで出品中の在庫の価格を入れて反映する（アプリと同じ公式APIの仕組み）。
  const sameDocument = () => {
    // 送り元のパネルと、確かめるタブが同じページか（Codex指摘）。
    if (!sender.tab?.url || asinFromUrl(sender.tab.url) !== asinFromUrl(sender.url)) throw new Error('商品ページが変わりました。ページを読み直してください。');
  };
  if (message.type === 'listing-items') {
    sameDocument();
    await verifySelection(tabId, message.asin);
    return listingItems(message.asin, adminCall);
  }
  if (message.type === 'listing-prices') {
    sameDocument();
    await verifySelection(tabId, message.asin);
    return listingPrices((Array.isArray(message.itemIds) ? message.itemIds : []).map(String), adminCall);
  }
  if (message.type === 'listing-market') {
    sameDocument();
    await verifySelection(tabId, message.asin);
    return listingMarket(message.asin, adminCall);
  }
  if (message.type === 'listing-price-write') {
    sameDocument();
    await verifySelection(tabId, message.asin);
    return writeListingPrice({
      asin: message.asin, itemId: String(message.itemId ?? ''), accountId: message.accountId, sellerSku: message.sellerSku,
      expectedPrice: Number(message.expectedPrice), price: Number(message.price),
    }, adminCall);
  }
  if (message.type === 'catalog-update-option') {
    await verifySelection(tabId, message.pageAsin ?? message.asin);
    return updateOptionPrice(message.asin, message);
  }
  throw new Error('操作を確認できませんでした。');
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const id = ++nextRequestId;
  pending.set(id, Date.now());
  handle(message, sender).then(
    data => reply({ ok: true, data }),
    error => reply({ ok: false, code: error.code, message: error.message || '処理できませんでした。' }),
  ).finally(() => { pending.delete(id); });
  return true;
});


