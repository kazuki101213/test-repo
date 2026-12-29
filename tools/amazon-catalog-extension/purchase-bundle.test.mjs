// 2026-12-29：ヤフオクのまとめて取引の組を、支払い画面から管理アプリへ控える。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
const content = await readFile(new URL('./purchase-payment.js', import.meta.url), 'utf8');
const background = await readFile(new URL('./background.js', import.meta.url), 'utf8');
const flush = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); await new Promise(r => setTimeout(r, 0)); };

// 支払い画面：読めなければ3回まで読み直し、読めたら1回だけ送る。支払い方法が読めなくても組は送る。
async function open(url, { ids, failures = 0, radios = [] }) {
  const sent = [], timers = [];
  let reads = 0;
  const link = { textContent: 'まとめて取引する商品を見る', getAttribute: () => '/trade/bundle?aid=g1257428329' };
  const page = html => html === 'top' ? { querySelectorAll: () => ids ? [link] : [] }
    : { getElementById: () => ({ textContent: JSON.stringify({ props: { pageProps: { initialState: { bundle: { bundle: { items: ids.map(auctionId => ({ auctionId })) } } } } } }) }) };
  const context = vm.createContext({
    URL, URLSearchParams, console, Map, Set, setTimeout: f => { f(); }, setInterval: f => { timers.push(f); }, window: {}, location: new URL(url),
    MutationObserver: class { observe() {} }, NodeFilter: {}, DOMParser: class { parseFromString(html) { return page(html); } },
    document: { documentElement: { hasAttribute: () => false, setAttribute() {} }, body: { innerText: '' }, addEventListener() {},
      querySelectorAll: selector => selector === 'input[type=radio]' ? radios : [] },
    fetch: async target => { reads++; if (reads <= failures) throw new Error('offline');
      const u = new URL(target, 'https://contact.auctions.yahoo.co.jp'); return { ok: true, url: u.href, text: async () => u.pathname === '/trade/top' ? 'top' : 'bundle' }; },
    chrome: { runtime: { id: 'x', sendMessage: async message => { sent.push(JSON.parse(JSON.stringify(message))); } } },
  });
  vm.runInContext(content, context);
  await flush();
  for (let i = 0; i < 6; i++) { timers.forEach(f => f()); await flush(); }
  return { sent, reads };
}
const pay = 'https://contact.auctions.yahoo.co.jp/buyer/payment/input?aid=g1257428329&oid=1';
const three = ['g1257428329', 't1257424825', 'l1257571806'];
const group = { type: 'purchase-bundle', marketplace: 'ヤフオク', itemId: 'g1257428329', members: ['t1257424825', 'l1257571806'] };
assert.deepEqual((await open(pay, { ids: three })).sent, [group]);
assert.deepEqual((await open(pay, { ids: three, failures: 2 })).sent, [group]);
const offline = await open(pay, { ids: three, failures: 99 });
assert.deepEqual(offline.sent, []); assert.equal(offline.reads, 3);
const single = await open(pay, { ids: null }); // まとめて取引でない
assert.deepEqual(single.sent, []); assert.equal(single.reads, 1);
assert.deepEqual((await open('https://contact.auctions.yahoo.co.jp/trade/top?aid=g1257428329', { ids: three })).sent, []);
// 支払い方法も読めた時：組の一覧は1回だけ読み、支払い方法は3件とも送る
const label = { innerText: 'PayPayクレジット', getClientRects: () => [1] };
const both = await open(pay, { ids: three, radios: [{ name: 'pay', checked: true, closest: () => label, getAttribute: () => '' }] });
assert.equal(both.reads, 2);
assert.deepEqual(both.sent.filter(m => m.type === 'purchase-payment').map(m => m.itemId), three);
assert.deepEqual(both.sent.filter(m => m.type === 'purchase-bundle'), [group]);

// 裏の処理：同時に届いても1つも消えず、組は record_purchase_bundle へ送る。
const start = background.indexOf("const PAYMENT_QUEUE = "), end = background.indexOf('async function handle(message, sender)');
assert.ok(start > 0 && end > start);
let stored = {}, token = null; const calls = [];
const storage = { get: async key => { await flush(); return { [key]: structuredClone(stored[key]) }; }, set: async values => { await flush(); stored = { ...stored, ...structuredClone(values) }; } };
const { queuePurchasePayment, queuePurchaseBundle, flushPurchasePayments } = new Function('storage', 'chrome', 'openAdminToken', 'fetch', 'API', 'PUBLIC_KEY',
  background.slice(start, end) + '\nreturn { queuePurchasePayment, queuePurchaseBundle, flushPurchasePayments };')(
  storage, { runtime: { id: 'x' } }, async () => token, async (url, init) => { calls.push([url.split('/').pop(), JSON.parse(init.body)]); return { ok: true, status: 200 }; }, 'https://db.test', 'key');
const sender = { id: 'x', tab: { id: 1, url: pay } };
await Promise.all([queuePurchasePayment({ marketplace: 'ヤフオク', itemId: 'g1257428329', method: 'other', last4: null, label: 'PayPayクレジット' }, sender), queuePurchaseBundle(group, sender),
  queuePurchasePayment({ marketplace: 'ヤフオク', itemId: 't1257424825', bundleOf: 'g1257428329', method: 'other', last4: null, label: 'PayPayクレジット' }, sender)]);
await flushPurchasePayments();
assert.equal(Object.keys(stored.purchasePaymentQueue).length, 3); // ログインが無い間は貯めておく
for (const bad of [{ ...group, members: [] }, { ...group, members: ['g1257428329'] }, { ...group, members: ['<x>'] }, { ...group, itemId: 't1257424825', members: ['g1257428329'] }, { ...group, marketplace: 'メルカリ' }])
  await assert.rejects(queuePurchaseBundle(bad, sender));
await assert.rejects(queuePurchaseBundle(group, { id: 'x', tab: { id: 1, url: 'https://contact.auctions.yahoo.co.jp/trade/top?aid=g1257428329' } }));
token = 'token'; await flushPurchasePayments();
assert.deepEqual(stored.purchasePaymentQueue, {});
assert.deepEqual(calls.find(([name]) => name === 'record_purchase_bundle')[1], { p_marketplace: 'ヤフオク', p_bundle_key: 'g1257428329', p_item_ids: three });
assert.equal(calls.filter(([name]) => name === 'record_purchase_payment').length, 2);
// 買ったあとの画面（ストアの取引ナビ）の控えは、支払い画面の控えを消さず、支払い日に使わない印を付けて送る
token = null; calls.length = 0;
const paidStore = { marketplace: 'ヤフオク', itemId: 'q1254896262', method: 'other', last4: null, label: 'PayPayクレジット' };
await queuePurchasePayment(paidStore, { id: 'x', tab: { id: 1, url: 'https://buy.auctions.yahoo.co.jp/order/review?auctionId=q1254896262' } });
await queuePurchasePayment(paidStore, { id: 'x', tab: { id: 1, url: 'https://buy.auctions.yahoo.co.jp/order/status?auctionId=q1254896262' } });
await flushPurchasePayments();
token = 'token'; await flushPurchasePayments();
assert.deepEqual(calls.map(([, body]) => body.p_after_purchase), [undefined, true]);
assert.deepEqual(stored.purchasePaymentQueue, {});
console.log('purchase-bundle ok');
