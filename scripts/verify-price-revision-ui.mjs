// 2026-12-31 ユーザー指示「Amazon価格改定のボタンを押したら、ログイン者ごとにフィルターチェックしてほしい」「石川さんは、長部ね」
// ビルドした管理アプリを本物のChromeで開き、長部・石嶋のそれぞれで、本人の担当分だけが並び、フィルターのチェックも合うことを確かめる。
// 接続先はこの中で立てる作り物だけ（本番のデータベースには触れない）。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';

const port = 41877, origin = `http://localhost:${port}`;
const work = mkdtempSync(join(tmpdir(), 'price-revision-')), dist = join(work, 'dist');
const sleep = ms => new Promise(done => setTimeout(done, ms));

// Chrome は起動に時間がかかることがあるので、ビルドの前に起こしておく。
const candidates = [process.env.CHROME_BIN, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
const binary = candidates.find(path => path && existsSync(path));
assert(binary, 'Chromeが見つかりません。CHROME_BIN に場所を入れてください。');
const profile = join(work, 'profile');
const chrome = spawn(binary, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--no-sandbox', '--hide-scrollbars',
  '--disable-gpu', '--disable-dev-shm-usage', '--disable-background-networking', '--disable-component-update', '--disable-sync', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
let chromeLog = ''; chrome.stderr.on('data', chunk => { chromeLog = (chromeLog + chunk).slice(-3000); });

const built = spawnSync('pnpm', ['--dir', 'apps/admin', 'exec', 'vite', 'build', '--base', '/', '--outDir', dist, '--emptyOutDir'],
  { encoding: 'utf8', env: { ...process.env, VITE_SUPABASE_URL: origin, VITE_SUPABASE_ANON_KEY: 'fixture' } });
if (built.status !== 0) { chrome.kill(); throw new Error(`ビルドに失敗しました\n${built.stdout}\n${built.stderr}`); }

// ── 作り物のデータベース ─────────────────────────────
const staff = [['AA', 'admin', true, 1], ['EE', 'purchaser', false, 3], ['II', 'deliverer', false, 5], ['OO', 'admin', true, null]].map(([code, role, inventory_purchaser, roster_order]) => (
  { id: `staff-${code}`, code, name: code === 'OO' ? '石嶋俊紀' : code, display_name: null, role, is_active: true, is_owner: code === 'AA', roster_order, assignable: code !== 'OO', inventory_purchaser }));
const user = { id: 'user-fixture', aud: 'authenticated', role: 'authenticated', email: 'fixture@example.invalid', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
const item = (serial, code, status = '出品中', sales_channel = 'FBA2') => ({ id: `item-${serial}`, sku: `${serial}-${code}II-20261201-1000`, lot_seq: serial, is_accessory: false, title: '本体', model_no: 'MODEL', product_no: null, asin: null, status, condition: '非常に良い',
  marketplace: 'メルカリ', marketplace_item_id: null, marketplace_url: null, sales_channel, purchaser_id: `staff-${code}`, purchaser_name: code, deliverer_name: 'II', cost_amount: 1000, purchased_at: '2026-12-01',
  planned_price: 2000, planned_payout: 1500, expected_profit: 400, memo: null, latest_comment: null, product_sold_price: null, product_profit: null });
const items = [item(1009, 'AA'), item(1008, 'AA', '受取前'), item(1007, 'OO'), item(1006, 'EE'), item(1005, 'AA', '出品中', '自己発送1'), item(1004, 'OO', '出品中', 'メルカリ'), item(1003, 'OO', '出品中', 'FBA1'), item(1002, 'EE', '販売済')];
let me; const unknown = new Set();
async function database(request, url, body) {
  const path = url.pathname, id = /^eq\.(.+)$/.exec(url.searchParams.get('id') ?? '')?.[1];
  if (path === '/auth/v1/user') return user;
  if (path === '/rest/v1/profiles') return [{ staff_id: me }];
  if (path === '/rest/v1/staff') return id ? staff.filter(row => row.id === id) : staff;
  if (path === '/rest/v1/rpc/read_inventory_page') {
    const { states = {}, purchaserIds = [] } = body.p_filters, has = (list, value) => !list?.length || list.includes(value);
    const page = items.filter(row => has(purchaserIds, row.purchaser_id) && has(states.status, row.status) && has(states.sales_channel, row.sales_channel));
    return { rows: page, ids: page.map(row => row.id), fingerprints: Object.fromEntries(page.map(row => [row.id, '1'])), total: page.length, revision: page.map(row => row.id).join() };
  }
  if (path === '/rest/v1/rpc/read_resource_snapshot') return { rows: [], ids: [], fingerprints: {}, total: 0, revision: '1' };
  if (path === '/rest/v1/rpc/purchase_sync') return { requestId: null, profiles: [] };
  if (/^\/rest\/v1\/(products|items|payment_cards|purchase_draft_fill_staff|marketplace_purchase_drafts)$/.test(path) && request.method === 'GET') return [];
  return undefined;
}
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (request, response) => {
  const url = new URL(request.url, origin);
  const send = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
  if (/^\/(rest|auth|functions|storage|realtime)\/v1\//.test(url.pathname)) {
    let text = ''; for await (const chunk of request) text += chunk;
    let body = null; try { body = text ? JSON.parse(text) : null; } catch { /* JSON 以外は使わない */ }
    const value = await database(request, url, body);
    if (value === undefined) { unknown.add(`${request.method} ${url.pathname}`); return send(400, { message: '作り物のデータベースにありません', code: 'FIXTURE' }); }
    if (Array.isArray(value) && String(request.headers.accept).includes('pgrst.object')) {
      return value.length === 1 ? send(200, value[0]) : send(406, { code: 'PGRST116', details: `The result contains ${value.length} rows`, message: 'JSON object requested, multiple (or no) rows returned' });
    }
    return send(200, value);
  }
  const file = join(dist, normalize(url.pathname));
  const found = file.startsWith(dist) && extname(file) && existsSync(file) ? file : join(dist, 'index.html');
  response.writeHead(200, { 'content-type': types[extname(found)] ?? 'application/octet-stream' }); response.end(readFileSync(found));
});
await new Promise(done => server.listen(port, done));

// ── Chrome（DevTools の口だけを使うので、追加のライブラリは要らない） ─────────
async function open(width, height) {
  const portFile = join(profile, 'DevToolsActivePort');
  const ready = () => existsSync(portFile) && readFileSync(portFile, 'utf8').includes('\n');
  for (let n = 0; n < 600 && !ready() && chrome.exitCode === null; n++) await sleep(100);
  assert(ready(), `Chromeが立ち上がりませんでした（終了 ${chrome.exitCode}）\n${chromeLog}`);
  const devtools = `http://127.0.0.1:${readFileSync(portFile, 'utf8').split('\n')[0]}`;
  const target = await (await fetch(`${devtools}/json/new?about:blank`, { method: 'PUT' })).json();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
  let sequence = 0; const waiting = new Map(), problems = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) { const { done, fail } = waiting.get(message.id); waiting.delete(message.id); message.error ? fail(new Error(message.error.message)) : done(message.result); }
    else if (message.method === 'Runtime.exceptionThrown') problems.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
  };
  const send = (method, params = {}) => new Promise((done, fail) => { const id = ++sequence; waiting.set(id, { done, fail }); socket.send(JSON.stringify({ id, method, params })); });
  const run = async (fn, ...args) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width <= 760 });
  const token = ['{"alg":"none"}', JSON.stringify({ sub: user.id, exp: 4102444800 }), 'x'].map(part => Buffer.from(part).toString('base64url')).join('.');
  const session = JSON.stringify({ access_token: token, refresh_token: 'fixture', token_type: 'bearer', expires_in: 3600000, expires_at: 4102444800, user });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('sb-localhost-auth-token', ${JSON.stringify(session)});` });
  await send('Page.navigate', { url: `${origin}/` });

  const until = async (label, fn, ...args) => {
    for (let n = 0; n < 150; n++) { if (await run(`(...args) => !!(${fn})(...args)`, ...args).catch(() => false)) return; await sleep(100); }
    throw new Error(`${label} を待ちましたが出ませんでした。\n画面：${await run(() => document.body.innerText.slice(0, 1500))}\n例外：${problems.join('\n')}\n未対応：${[...unknown].join(', ')}`);
  };
  const press = async (label, fn, ...args) => {
    await until(label, fn, ...args);
    const point = await run(`(...args) => { const found = (${fn})(...args); const b = found.getBoundingClientRect(); const x = b.x + b.width / 2, y = b.y + b.height / 2; return { x, y, hit: found.contains(document.elementFromPoint(x, y)) }; }`, ...args);
    assert(point.hit, `${label} が画面の中で押せる場所にありません（${Math.round(point.x)}, ${Math.round(point.y)}）`);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: 'left', clickCount: 1 });
  };
  // 見た目も確かめたいときは SCREENSHOT_LOG=1 で、画像（JPEG・base64）を記録に出す。
  const shot = async name => {
    if (!process.env.SCREENSHOT_LOG) return;
    const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 45 });
    for (let n = 0; n < data.length; n += 4000) console.log(`SHOT ${width}-${name} ${data.slice(n, n + 4000)}`);
  };
  return { run, until, press, shot, problems, close: () => socket.close() };
}

// ── 画面の中で動かす小さな関数（文字にして Chrome へ渡す） ─────────────
const byText = (scope, text) => `() => { const scope = ${scope}; return scope && [...scope.querySelectorAll('button')].find(b => b.textContent.trim() === '${text}' && b.getClientRects().length); }`;
const purchaserBoxes = `[...document.querySelectorAll('.inventory-multi-filter fieldset')].find(set => set.querySelector('legend').textContent === '仕入担当者').querySelectorAll('label')`;
const shown = () => [...document.querySelectorAll('.approved-inventory-row[data-item-id]')].map(row => row.dataset.itemId.slice(5)).join();

try {
  for (const [width, height] of [[390, 844], [1440, 900]]) for (const [code, listed, checks, after] of [
    ['AA', '1009,1006,1005', ['AA 長部 一輝:true', '石嶋俊紀:false', 'EE 石川 秀樹:true'], '1009,1005'],
    ['OO', '1007,1003', ['AA 長部 一輝:false', '石嶋俊紀:true'], '1009,1007,1006,1005,1003'],
  ]) {
    me = `staff-${code}`;
    const page = await open(width, height), label = `幅${width}・${code}`;
    const list = expected => page.until(`${label}：一覧が ${expected}`, `expected => (${shown})() === expected`, expected);
    const boxes = () => page.run(`() => [...${purchaserBoxes}].map(l => l.textContent + ':' + l.querySelector('input').checked)`);
    await page.press('在庫のタブ', byText(`document.querySelector('.app-navigation-bar nav')`, '在庫'));
    await list(items.map(row => row.lot_seq).join());
    await page.press('Amazon価格改定', byText(`document.querySelector('.inventory-registration-actions')`, 'Amazon価格改定'));
    await list(listed);
    if (width <= 760) await page.press('検索・絞り込み', () => document.querySelector('.inventory-filter-toggle'));
    await page.press('フィルター', () => document.querySelector('.inventory-multi-filter > summary'));
    assert.deepEqual(await boxes(), checks, `${label}：仕入担当者のチェック`);
    // 最後にチェックが入っている人（長部なら石川、石嶋なら本人）を外せる。
    const last = `() => [...${purchaserBoxes}].filter(l => l.querySelector('input').checked).at(-1).querySelector('input')`;
    await page.run(`() => (${last})().scrollIntoView({ block: 'center' })`); await sleep(200);
    await page.shot(`${code}-filter`);
    await page.press('チェックを外す', last);
    await list(after);
    assert.deepEqual(await boxes(), checks.map((text, n) => n === checks.findLastIndex(c => c.endsWith('true')) ? text.replace('true', 'false') : text), `${label}：外したあとのチェック`);
    assert.deepEqual(page.problems, [], `${label}：画面で例外が出ました`);
    page.close();
    console.log(`PASS ${label}：本人の担当分だけが並び、チェックを外せる`);
  }
} finally {
  chrome.kill(); server.close(); server.closeAllConnections();
  await sleep(300);
  try { rmSync(work, { recursive: true, force: true }); } catch { /* Chrome の片付けが遅れても、確認の結果は変わらない */ }
}
