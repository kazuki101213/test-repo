// 2026-12-31：本体とリモコン（結び付いた付属品）の検品は別々。ビルドした納品アプリを本物のChromeで開き、
// スマホ幅・パソコン幅で、付属品の行の「検品完了」が見えて押せること、本体とは別に保存されることを確かめる。
// 接続先はこの中で立てる作り物だけ（本番のデータベースには触れない）。見た目は SCREENSHOT_LOG=1 で記録に出す。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';

const port = 41876, origin = `http://localhost:${port}`, app = 'delivery';
const work = mkdtempSync(join(tmpdir(), 'accessory-inspection-'));
const sleep = ms => new Promise(done => setTimeout(done, ms));
const binary = [process.env.CHROME_BIN, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium'].find(path => path && existsSync(path));
assert(binary, 'Chromeが見つかりません。CHROME_BIN に場所を入れてください。');
const profile = join(work, 'profile');
const chrome = spawn(binary, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--no-sandbox', '--hide-scrollbars',
  '--disable-gpu', '--disable-dev-shm-usage', '--disable-background-networking', '--disable-component-update', '--disable-sync', 'about:blank'], { stdio: 'ignore' });
const build = () => new Promise((done, fail) => {
  const child = spawn('pnpm', ['--dir', `apps/${app}`, 'exec', 'vite', 'build', '--base', '/', '--outDir', join(work, app), '--emptyOutDir'],
    { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, VITE_SUPABASE_URL: origin, VITE_SUPABASE_ANON_KEY: 'fixture' } });
  child.on('exit', code => code === 0 ? done() : fail(new Error('納品アプリのビルドに失敗しました')));
});

const person = { id: 'staff-mm', code: 'MM', name: '見本の担当者', display_name: null, role: 'deliverer', is_active: true, is_owner: false, can_use_bid_calculator: false };
const user = { id: 'user-fixture', aud: 'authenticated', role: 'authenticated', email: 'fixture@example.invalid', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
const common = { lot_seq: 9681, status: '検品中', work_stream: null, asin: null, condition: '良い', purchased_at: '2026-12-20', marketplace_url: null, sold_price: null, payout_amount: null, accessories: null,
  description: null, description_template: null, manufacture_year: null, sales_channel: 'メルカリ', planned_price: null, deliverer_id: person.id, purchaser_name: '仕入', deliverer_name: person.name, memo: null,
  product_registered: false, inspected: false, photo_uploaded: false, packed_on: null, shipped_on: null, amazon_returned_on: null, reference_image_url: null, photo_count: 0, last_comment_at: null,
  malfunction_reported: false, malfunction_comment: null, malfunction_reported_at: null, malfunction_resolved_at: null, summary_only: true, inventory_group_serial: '9681' };
let body, remote, calls, revision = 0;
const reset = () => {
  body = { ...common, id: 'body', sku: '9681-AAMM-20261220-183', is_accessory: false, title: 'ブルーレイ', model_no: 'BDZ-SAMPLE1', marketplace: 'ヤフオク', marketplace_item_id: 'x0000000001', tracking_no: '100000000001', accessory_inspection: null };
  remote = { ...common, id: 'remote', sku: '9681a-AAMM-20261220-15', is_accessory: true, title: 'リモコン RMT-SAMPLE', model_no: null, marketplace: 'メルカリ', marketplace_item_id: 'm00000000002', tracking_no: '100000000002', accessory_inspection: 'pending' };
  calls = []; revision++;
};
reset();
function database(url, sent) {
  const path = url.pathname;
  if (path === '/auth/v1/user') return user;
  if (path === '/rest/v1/profiles') return [{ staff_id: person.id }];
  if (path === '/rest/v1/staff') return [person];
  if (path === '/rest/v1/rpc/read_inventory_page') return { rows: [body, remote], ids: ['body', 'remote'], fingerprints: { body: `b${revision}`, remote: `r${revision}` }, total: 1, revision: String(revision), unchanged: false };
  if (path === '/rest/v1/rpc/read_resource_snapshot') return { rows: [], ids: [], fingerprints: {}, total: 0, revision: '1' };
  if (path === '/rest/v1/v_delivery_tasks') return [url.searchParams.get('id') === 'eq.remote' ? remote : body];
  if (path === '/rest/v1/rpc/set_accessory_inspection') { calls.push(['accessory', sent.p_item_id, sent.p_done]); remote = { ...remote, accessory_inspection: sent.p_done ? 'done' : 'pending' }; revision++; return null; }
  if (path === '/rest/v1/rpc/perform_inventory_action') { calls.push(['body', sent.p_item_id, sent.p_action]); body = { ...body, status: '商品登録前', inspected: true }; remote = { ...remote, status: '商品登録前' }; revision++; return null; }
  if (path === '/rest/v1/rpc/list_delivery_item_notices') return [];
  return undefined;
}
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (request, response) => {
  const url = new URL(request.url, origin);
  const send = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
  if (/^\/(rest|auth|functions|storage|realtime)\/v1\//.test(url.pathname)) {
    let text = ''; for await (const chunk of request) text += chunk;
    let body = null; try { body = text ? JSON.parse(text) : null; } catch { /* JSON 以外は使わない */ }
    const value = database(url, body);
    if (value === undefined) return send(400, { message: '作り物のデータベースにありません', code: 'FIXTURE' });
    return send(200, Array.isArray(value) && String(request.headers.accept).includes('pgrst.object') ? value[0] : value);
  }
  const dist = join(work, app), file = join(dist, normalize(url.pathname));
  const found = file.startsWith(dist) && extname(file) && existsSync(file) ? file : join(dist, 'index.html');
  response.writeHead(200, { 'content-type': types[extname(found)] ?? 'application/octet-stream' }); response.end(readFileSync(found));
});

async function open(width, height, path, now) {
  const portFile = join(profile, 'DevToolsActivePort');
  const ready = () => existsSync(portFile) && readFileSync(portFile, 'utf8').includes('\n');
  for (let n = 0; n < 600 && !ready() && chrome.exitCode === null; n++) await sleep(100);
  assert(ready(), 'Chromeが立ち上がりませんでした');
  const target = await (await fetch(`http://127.0.0.1:${readFileSync(portFile, 'utf8').split('\n')[0]}/json/new?about:blank`, { method: 'PUT' })).json();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
  let sequence = 0; const waiting = new Map(), problems = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) { const { done, fail } = waiting.get(message.id); waiting.delete(message.id); message.error ? fail(new Error(message.error.message)) : done(message.result); }
    else if (message.method === 'Runtime.exceptionThrown') problems.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
  };
  const send = (method, params = {}) => new Promise((done, fail) => { const id = ++sequence; waiting.set(id, { done, fail }); socket.send(JSON.stringify({ id, method, params })); });
  const run = async expression => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width <= 760 });
  const token = ['{"alg":"none"}', JSON.stringify({ sub: user.id, exp: 4102444800 }), 'x'].map(part => Buffer.from(part).toString('base64url')).join('.');
  const session = JSON.stringify({ access_token: token, refresh_token: 'fixture', token_type: 'bearer', expires_in: 3600000, expires_at: 4102444800, user });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('sb-localhost-auth-token', ${JSON.stringify(session)});` });
  // 請求書の画面は端末の日付を使うので、決まった日で開く。
  if (now) await send('Page.addScriptToEvaluateOnNewDocument', { source: `{ const Real = Date, start = Real.now(), at = Real.parse(${JSON.stringify(now)}); window.Date = class extends Real { constructor(...a) { a.length ? super(...a) : super(at + Real.now() - start); } static now() { return at + Real.now() - start; } }; }` });
  await send('Page.navigate', { url: origin + path });
  const until = async (label, expression) => {
    for (let n = 0; n < 150; n++) { if (await run(`!!(${expression})`).catch(() => false)) return; await sleep(100); }
    throw new Error(`幅${width}：${label} を待ちましたが出ませんでした。\n画面：${await run('document.body.innerText.slice(0, 1500)')}\n例外：${problems.join('\n')}`);
  };
  const press = async (label, expression) => {
    await until(label, expression);
    const point = await run(`(() => { const found = ${expression}; found.scrollIntoView({ block: 'center' }); const b = found.getBoundingClientRect(); const x = b.x + b.width / 2, y = b.y + b.height / 2; return { x, y, w: b.width, h: b.height, hit: found.contains(document.elementFromPoint(x, y)) }; })()`);
    assert(point.hit, `幅${width}：${label} が押せる場所にありません`);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: 'left', clickCount: 1 });
    return point;
  };
  const shot = async name => {
    if (process.env.SCREENSHOT_DIR) { const { data } = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(process.env.SCREENSHOT_DIR, `${name}-${width}.png`), Buffer.from(data, 'base64')); return; }
    if (!process.env.SCREENSHOT_LOG) return;
    const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 60 });
    for (let n = 0; n < data.length; n += 4000) console.log(`SHOT ${name}-${width} ${data.slice(n, n + 4000)}`);
  };
  return { run, until, press, shot, problems, close: () => socket.close() };
}
const button = (scope, text) => `[...document.querySelectorAll('${scope} button')].find(b => b.getClientRects().length && b.textContent.trim().startsWith('${text}'))`;
const accessory = '[data-item-id="remote"] .accessory-inspection';
const dialogYes = `[...document.querySelectorAll('dialog[open] button')].find(b => b.textContent === 'はい')`;
const inside = selector => `(() => { const row = document.querySelector('[data-item-id="remote"]').getBoundingClientRect(), b = document.querySelector('${selector}').getBoundingClientRect(); return b.width > 0 && b.left >= row.left - 1 && b.right <= row.right + 1 && b.bottom <= row.bottom + 1 && b.right <= innerWidth; })()`;

try {
  await Promise.all([build(), new Promise(done => server.listen(port, done))]);
  for (const [width, height] of [[360, 740], [390, 844], [1280, 900], [1600, 900]]) {
    reset();
    const page = await open(width, height, '/');
    await page.until('付属品の検品完了', button(accessory, '検品完了'));
    assert(await page.run(inside(`${accessory} .btn`)), `幅${width}：付属品の「検品完了」が付属品の行からはみ出しています`);
    await page.run(`document.querySelector('[data-item-id="remote"]').scrollIntoView({ block: 'center' })`); await sleep(300);
    await page.shot('1-before');
    // 本体を先に押す：付属品は別だと確認の画面に出て、本体だけが保存される
    await page.press('本体の検品完了', button('.approved-delivery-body > .delivery-record-actions', '検品完了'));
    await page.until('本体だけという説明', `document.querySelector('dialog[open]')?.textContent.includes('本体だけの検品です')`);
    await page.shot('2-body-dialog');
    await page.press('はい', dialogYes);
    await page.until('本体の次の操作', button('.approved-delivery-body > .delivery-record-actions', '検品完了取消'));
    await page.until('付属品のボタンが残る', button(accessory, '検品完了'));
    assert.deepEqual(calls, [['body', 'body', 'inspection_complete']]);
    // 付属品を押す
    await page.press('付属品の検品完了', button(accessory, '検品完了'));
    await page.until('付属品だけという説明', `document.querySelector('dialog[open]')?.textContent.includes('この付属品だけの記録です')`);
    await page.press('はい', dialogYes);
    await page.until('検品済み', `document.querySelector('${accessory}')?.textContent === '検品済み検品完了取消'`);
    assert(await page.run(inside(`${accessory} .btn`)), `幅${width}：付属品の「検品完了取消」が付属品の行からはみ出しています`);
    await page.run(`document.querySelector('[data-item-id="remote"]').scrollIntoView({ block: 'center' })`); await sleep(300);
    await page.shot('3-done');
    await page.press('取消', button(accessory, '検品完了取消'));
    await page.press('はい', dialogYes);
    await page.until('戻る', `document.querySelector('${accessory}')?.textContent === '検品完了'`);
    assert.deepEqual(calls.slice(1), [['accessory', 'remote', true], ['accessory', 'remote', false]]);
    assert.deepEqual(page.problems, [], `幅${width}：例外が出ました`);
    page.close();
    console.log(`PASS 本体と付属品の検品 幅${width}`);
  }
} finally {
  chrome.kill(); server.close(); server.closeAllConnections();
  await sleep(300);
  try { rmSync(work, { recursive: true, force: true }); } catch { /* Chrome の片付けが遅れても、確認の結果は変わらない */ }
}
