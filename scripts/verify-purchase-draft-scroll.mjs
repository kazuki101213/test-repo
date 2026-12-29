// 2026-12-29 ユーザー指示「仕入れリストの反映をした時に画面が上に行っちゃうの、これ上に行かないようにしてほしい」
// ビルドした管理アプリを本物のChromeで開き、長い仕入れリストの途中で 反映 → 登録・閉じる をしても、見ていた位置が動かないことを確かめる。
// 接続先はこの中で立てる作り物だけ（本番のデータベースには触れない）。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';

const port = 41873, origin = `http://localhost:${port}`;
const work = mkdtempSync(join(tmpdir(), 'draft-scroll-')), dist = join(work, 'dist');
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
const me = { id: 'staff-aa', code: 'AA', name: '長部一輝', display_name: 'AA 長部 一輝', role: 'admin', is_active: true, is_owner: true };
const helper = { id: 'staff-ii', code: 'II', name: '久保田真由', display_name: 'II 久保田 真由', role: 'deliverer', is_active: true };
const user = { id: 'user-fixture', aud: 'authenticated', role: 'authenticated', email: 'fixture@example.invalid', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
let drafts, items, unknown;
function reset() {
  unknown = new Set();
  drafts = Array.from({ length: 30 }, (_, n) => ({
    id: `draft-${n}`, marketplace: 'メルカリ', marketplace_item_id: `m9000000${String(n).padStart(2, '0')}`, marketplace_url: `https://jp.mercari.com/item/m9000000${String(n).padStart(2, '0')}`,
    account_label: 'メルカリ1', title: `ブルーレイレコーダー ${n}`, purchased_at: '2026-12-20', cost_amount: 10000 + n, product_id: null, model_no: `MODEL-${n}`, product_no: null,
    asin: null, planned_price: 20000, planned_payout: 17000, deliverer_id: helper.id, purchaser_id: me.id, work_stream: 'ブルーレイ', state: 'draft',
    // 行の高さがそろわない一覧にする
    variant_reason: n % 3 ? null : '題名の色で選びました', first_seen_at: '2026-12-20T00:00:00Z', last_seen_at: '2026-12-20T00:00:00Z',
  }));
  items = Array.from({ length: 40 }, (_, n) => item(1040 - n));
}
function item(serial, extra = {}) {
  return { id: `item-${serial}`, sku: `${serial}-AAII-20261201-1000`, lot_seq: serial, is_accessory: false, title: '本体', model_no: 'MODEL', product_no: null, asin: null, status: '受取前', condition: '非常に良い',
    marketplace: 'メルカリ', marketplace_item_id: null, marketplace_url: null, sales_channel: 'FBA2', purchaser_name: 'AA', deliverer_name: 'II', cost_amount: 1000, purchased_at: '2026-12-01',
    planned_price: 2000, planned_payout: 1500, expected_profit: 400, memo: null, latest_comment: null, product_sold_price: null, product_profit: null, ...extra };
}
async function database(request, url, body) {
  const path = url.pathname, id = /^eq\.(.+)$/.exec(url.searchParams.get('id') ?? '')?.[1];
  const rows = list => id ? list.filter(row => row.id === id) : list;
  if (path === '/auth/v1/user') return user;
  if (path === '/rest/v1/profiles') return [{ staff_id: me.id }];
  if (path === '/rest/v1/staff') return rows([me, helper]);
  if (path === '/rest/v1/payment_cards') return [{ id: 'card', name: 'アメックスカード' }];
  if (path === '/rest/v1/purchase_draft_fill_staff') return [{ staff_id: helper.id }];
  if (path === '/rest/v1/products') return [];
  if (path === '/rest/v1/marketplace_purchase_drafts' && request.method === 'GET') { await sleep(250); return rows(drafts); }
  if (path === '/rest/v1/items' && request.method === 'GET') return [{ lot_seq: items[0].lot_seq }];
  if (path === '/rest/v1/items' && request.method === 'POST') {
    await sleep(150);
    const row = item(items[0].lot_seq + 1, { model_no: body.title });
    drafts = drafts.filter(draft => draft.id !== body.source_purchase_draft_id); items = [row, ...items];
    return [{ id: row.id, sku: row.sku }];
  }
  if (path === '/rest/v1/rpc/read_inventory_page') {
    await sleep(700);
    const page = items.slice(0, body.p_limit);
    return { rows: page, ids: page.map(row => row.id), fingerprints: Object.fromEntries(page.map(row => [row.id, '1'])), total: items.length, revision: String(items.length) };
  }
  if (path === '/rest/v1/rpc/read_resource_snapshot') return { rows: [], ids: [], fingerprints: {}, total: 0, revision: '1' };
  if (path === '/rest/v1/rpc/purchase_sync') return { requestId: null, profiles: [] };
  if (path === '/rest/v1/rpc/purchase_payment_hint') return [];
  if (path === '/functions/v1/purchase-draft-shipping') return { cod: null };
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
  // iPhone の Safari は、上の内容が変わったときに位置を自動で保つ働き（overflow-anchor）が無い。スマホ幅はそれを切って確かめる。
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('sb-localhost-auth-token', ${JSON.stringify(session)});
    ${width <= 760 ? `addEventListener('DOMContentLoaded',()=>{const s=document.createElement('style');s.textContent='*{overflow-anchor:none!important}';document.head.append(s);});` : ''}` });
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
const rowOf = `[...document.querySelectorAll('.purchase-draft-table tbody tr')].find(row => row.textContent.includes(id))`;
const reflectButton = `id => { const row = ${rowOf}; return row && [...row.querySelectorAll('button')].find(b => b.textContent === '反映'); }`;
const topOf = `id => { const row = ${rowOf}; return row ? row.getBoundingClientRect().top : null; }`;
const form = `() => [...document.querySelectorAll('.inventory-purchase-panel')].find(panel => panel.getClientRects().length && [...panel.querySelectorAll('input')].some(input => /^MODEL-/.test(input.value)))`;
const byText = (scope, text) => `() => { const scope = ${scope}; return scope && [...scope.querySelectorAll('button')].find(b => b.textContent.trim() === '${text}' && b.getClientRects().length); }`;

try {
  for (const [width, height] of [[390, 844], [1024, 768], [1440, 900], [1920, 1080]]) {
    reset();
    const page = await open(width, height);
    const mobile = width <= 760;
    const itemId = n => `m9000000${String(n).padStart(2, '0')}`;
    /** しばらく見続けて、行の高さが決めた位置から動かないことを確かめる。 */
    const stays = async (label, id, top, ms = 1500) => {
      let last; const end = Date.now() + ms;
      do { last = await page.run(topOf, id); assert(last !== null && Math.abs(last - top) <= 2, `幅${width}：${label}：${id} の位置が ${top} から ${last} に動きました（ページの位置 ${await page.run(() => scrollY)}）`); await sleep(50); } while (Date.now() < end);
    };
    const settleOn = async n => {
      await page.run(`id => (${reflectButton})(id).scrollIntoView({ block: 'center', inline: 'center' })`, itemId(n));
      await sleep(300);
      return page.run(topOf, itemId(n));
    };

    await page.press('在庫のタブ', byText(`document.querySelector('.app-navigation-bar nav')`, '在庫'));
    // スマホの仕入れリストは「在庫登録」を押したときだけ出る。パソコンは見出しを押して開く。
    if (mobile) await page.press('在庫登録', byText(`document.querySelector('.inventory-registration-actions')`, '在庫登録'));
    else await page.press('仕入れリスト', () => document.querySelector('.purchase-draft-panel > summary'));
    await page.until('仕入れリスト30件', () => document.querySelectorAll('.purchase-draft-table tbody tr').length === 30);
    await page.until('在庫の一覧', () => document.querySelectorAll('.approved-inventory-row[data-item-id]').length === 40);
    await sleep(500);

    // 1. 途中の行で「反映」：行の位置はそのままで、登録画面が見える。
    let top = await settleOn(18);
    const scrolled = await page.run(() => ({ page: scrollY, list: document.querySelector('.purchase-draft-panel .scroll').scrollTop }));
    assert(scrolled.page + scrolled.list > 300, `幅${width}：一覧の途中まで動かせていません`);
    await page.shot('1-before');
    await page.press('反映', reflectButton, itemId(18));
    await page.until('登録画面', `() => !!(${form})()`);
    await stays('反映', itemId(18), top);
    await page.shot('2-reflected');
    const field = await page.run(`() => { const input = (${form})().querySelector('input'); const b = input.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, hit: input === document.elementFromPoint(b.x + 5, b.y + b.height / 2) }; }`);
    assert(field.top >= 0 && field.bottom <= height && field.hit, `幅${width}：反映したあと、登録画面の最初の欄が見えていません ${JSON.stringify(field)}`);

    // 2. 登録：その行は消え、次の行が同じ高さに来る。
    await page.run(`() => (${byText(`(${form})()`, '在庫登録')})().scrollIntoView({ block: 'nearest' })`);
    await sleep(200);
    top = await page.run(topOf, itemId(18));
    await page.press('登録', byText(`(${form})()`, '在庫登録'));
    await page.until('行が消える', `id => !(${rowOf})`, itemId(18));
    await stays('登録', itemId(19), top, 2500);
    await page.until('登録した商品が在庫に出る', () => !!document.querySelector('[data-item-id="item-1041"]'));
    await stays('在庫の読み直し', itemId(19), top, 500);
    await page.shot('3-registered');
    assert.equal(await page.run(`() => !!(${form})()`), false, '登録したら登録画面は閉じる');

    // 3. 続けて次の行を開いて、登録せずに閉じる。
    await page.press('次の反映', reflectButton, itemId(19));
    await page.until('登録画面', `() => !!(${form})()`);
    await stays('続けて反映', itemId(19), top, 600);
    await page.press('閉じる', byText(`(${form})()`, '閉じる'));
    await page.until('登録画面が閉じる', `() => !(${form})()`);
    await stays('閉じる', itemId(19), top, 600);

    // 4. 一番下の行を登録しても、一つ前の行が見えたままになる。
    await settleOn(29);
    await page.press('最後の反映', reflectButton, itemId(29));
    await page.until('登録画面', `() => !!(${form})()`);
    await page.run(`() => (${byText(`(${form})()`, '在庫登録')})().scrollIntoView({ block: 'nearest' })`);
    await sleep(200);
    await page.press('登録', byText(`(${form})()`, '在庫登録'));
    await page.until('最後の行が消える', `id => !(${rowOf})`, itemId(29));
    await sleep(1500);
    const previous = await page.run(topOf, itemId(28));
    assert(previous > 0 && previous < height, `幅${width}：最後の行を登録したあと、一つ前の行が見えていません（${previous}）`);

    // 5. スマホで開いたままの手入力の画面は、次の通番号に進む（同じ番号を2回使わない）。
    if (mobile) assert.equal(await page.run(() => [...document.querySelectorAll('#inventory-purchase-panel label')].find(label => label.textContent.trim() === '通番号').querySelector('input').value), '1043');
    assert.deepEqual(page.problems, [], `幅${width}：画面で例外が出ました`);
    page.close();
    console.log(`PASS 幅${width}：反映・登録・閉じるで位置が動かない（ページ ${scrolled.page}px・一覧 ${scrolled.list}px 動かした所から）`);
  }
} finally {
  chrome.kill(); server.close(); server.closeAllConnections();
  await sleep(300);
  try { rmSync(work, { recursive: true, force: true }); } catch { /* Chrome の片付けが遅れても、確認の結果は変わらない */ }
}
