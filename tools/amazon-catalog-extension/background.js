import { asinFromUrl, readAmazonProduct } from './amazon.js';
import { catalogInsight, draftFillAddress, catalogLookup, catalogNumberPreview, catalogOwnerPreference, catalogPayout, catalogRegister, moveCatalogNumber, sharedKeepaKey, updateCatalogPrice, updateOptionPrice, validateAsin } from './catalog.js';
import { lookupKeepa } from './keepa.js';
import { bidStock } from './bid-stock.js';
import { API, PUBLIC_KEY } from './public-config.js';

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

async function checkLocalUpdate() {
  const current = chrome.runtime.getManifest().version;
  let found = null;
  let result = 'same';
  try {
    const response = await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' });
    if (!response.ok) throw new Error('manifest.json を読めません（' + response.status + '）');
    found = (await response.json()).version;
    if (typeof found !== 'string' || !/^\d+(\.\d+){0,3}$/.test(found)) throw new Error('版の数字を読めません');
    if (found !== current) result = busy() ? 'waiting' : 'reloading';
  } catch (error) {
    result = 'error: ' + (error?.message || error);
  }
  // 最後に確かめた時刻と結果を残す（ボタンの画面に出す）
  await storage.set({ localUpdateCheck: { at: Date.now(), running: current, found, result, pending: pending.size } }).catch(() => {});
  // 保存している間に新しい処理が始まっていたら、今回は切り替えない（Codex指摘）
  if (result !== 'reloading') return;
  if (busy()) {
    // 保存している間に新しい処理が始まっていたら、今回は切り替えず「待機中」に直しておく（Codex指摘）
    await storage.set({ localUpdateCheck: { at: Date.now(), running: current, found, result: 'waiting', pending: pending.size } }).catch(() => {});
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
  if (alarm.name === updateAlarm) void checkLocalUpdate().catch(console.error);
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

async function handle(message, sender) {
  await restrictedStorage;
  if (message?.type === 'fm:draftFillAddress') {
    // 送れるのは、そのオークションの購入手続き（取引ナビ）かストアのお届け先の画面からだけ。
    let page; try { page = new URL(sender.tab?.url || sender.url); } catch { throw new Error('画面を確認できません。'); }
    const path = page.pathname.replace(/\/$/, '');
    const okPage = sender.id === chrome.runtime.id && Boolean(sender.tab?.id) && (
      (page.origin === 'https://contact.auctions.yahoo.co.jp' && path === '/buyer/payment/input' && page.searchParams.get('aid') === message.aid) ||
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
    await verifySelection(tabId, message.asin);
    return moveCatalogNumber(message.asin, message);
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
    await verifySelection(tabId, message.asin);
    return updateCatalogPrice(message.asin, message);
  }
  if (message.type === 'catalog-update-option') {
    await verifySelection(tabId, message.asin);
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


