// 2026-12-29：入札の作業日。ビルドした2つのアプリを本物のChromeで開き、
// 納品アプリ（スマホ幅・パソコン幅）で日を押して送れること、管理アプリのダッシュボードに出ることを確かめる。
// 接続先はこの中で立てる作り物だけ（本番のデータベースには触れない）。見た目は SCREENSHOT_LOG=1 で記録に出す。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';

const port = 41874, origin = `http://localhost:${port}`;
const work = mkdtempSync(join(tmpdir(), 'bid-days-off-'));
const sleep = ms => new Promise(done => setTimeout(done, ms));
const binary = [process.env.CHROME_BIN, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium'].find(path => path && existsSync(path));
assert(binary, 'Chromeが見つかりません。CHROME_BIN に場所を入れてください。');
const profile = join(work, 'profile');
const chrome = spawn(binary, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--no-sandbox', '--hide-scrollbars',
  '--disable-gpu', '--disable-dev-shm-usage', '--disable-background-networking', '--disable-component-update', '--disable-sync', 'about:blank'], { stdio: 'ignore' });
const build = app => new Promise((done, fail) => {
  const child = spawn('pnpm', ['--dir', `apps/${app}`, 'exec', 'vite', 'build', '--base', '/', '--outDir', join(work, app), '--emptyOutDir'],
    { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, VITE_SUPABASE_URL: origin, VITE_SUPABASE_ANON_KEY: 'fixture' } });
  child.on('exit', code => code === 0 ? done() : fail(new Error(`${app} のビルドに失敗しました`)));
});

const people = {
  delivery: { id: 'staff-mm', code: 'MM', name: '株式会社吉光', display_name: null, role: 'deliverer', is_active: true, is_owner: false, can_use_bid_calculator: true },
  admin: { id: 'staff-aa', code: 'AA', name: '長部一輝', display_name: null, role: 'admin', is_active: true, is_owner: true, can_use_bid_calculator: false },
};
const user = { id: 'user-fixture', aud: 'authenticated', role: 'authenticated', email: 'fixture@example.invalid', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
let app = 'delivery', saved = [], withCard = true;
const month = (m, n) => ({ month: m + '-01', 仕入数: 20 * n, 仕入金額: 200000 * n, 販売数: 15 * n, 売上: 300000 * n, 振込金額: 250000 * n, 粗利益: 50000 * n, 経費: 10000 * n, 純利益: 40000 * n });
const monthsOf = n => ['2026-12', '2026-11', '2026-10', '2026-09'].map((m, i) => month(m, n + (3 - i) % 2));
const load = n => ({ on_hand: n * 4, awaiting_receipt: n, inspecting: n, amazon_returns: 0, awaiting_registration: 1, listed_on_hand: n, listed_in_fba: n * 2, trading_unshipped: 1, trading_shipped: 1, defective_on_hand: 0 });
const helpers = ['見本 担当者A', '見本 担当者B', '見本 担当者C'].map((deliverer_name, n) => ({ deliverer_id: 'd' + n, deliverer_name, ...load(n + 2) }));
const stock = n => ({ 現在庫数: 100 * n, 売上見込み合計: 2000000 * n, 見込み利益合計: 300000 * n });
const days = n => ({ conflicts: [], days: Array.from({ length: 7 }, (_, i) => ({ date: `2026-12-${23 + i}`, amount: (30000 + 15000 * ((i * 3) % 5)) * n, count: 2 + i % 3, profit: (5000 + 3000 * ((i * 2) % 4)) * n })) });
const payout = (account, d, k) => ({ account, group_id: account + d, fund_transfer_status: 'Succeeded', fund_transfer_date: d, group_end: d, total: 60000, line_total: 60000, lines: Array.from({ length: 6 }, (_, i) => ({ serial: String(9000 + k + i), product: '見本の型番' + (i + 1), sku: 's' + k + i, type: 'Shipment', description: null, owner_code: i % 2 ? 'OO' : 'AA', owner_name: null, amount: 10000 })) });
const cached = { stock: stock(2), monthly: monthsOf(2), workload: helpers, purchaser_summary: { stock: stock(1), months: monthsOf(1), workload: helpers.map(({ deliverer_name, ...row }) => row) }, purchase_forecast: { all: 400000, mine: 200000 },
  sell_through: { from: '2026-10-30', to: '2026-11-28', all: { items: 40, sold: 30 }, mine: { items: 20, sold: 14 } }, daily_sales_by_notice: { all: days(2), mine: days(1) },
  amazon_payout_summary: { owners: [{ code: 'AA', name: '長部一輝' }, { code: 'OO', name: '石嶋俊紀' }], payouts: [payout('Amazon2', '2026-12-25T03:00:00Z', 10), payout('Amazon2', '2026-12-18T03:00:00Z', 30)] } };
let today = '2026-12-29', months = { '2026-12': { days: [], sent_at: '2026-12-01T01:00:00Z' }, '2027-01': { days: [], sent_at: null } };
const calendar = () => ({ staff_id: 'staff-mm', staff_name: '株式会社吉光', today, weekdays: [1, 3, 5], months: Object.entries(months).map(([month, value]) => ({ month, ...value })) });
function database(url, body) {
  const path = url.pathname;
  if (path === '/auth/v1/user') return user;
  if (path === '/rest/v1/profiles') return [{ staff_id: people[app].id }];
  if (path === '/rest/v1/staff') return [people[app]];
  if (path === '/rest/v1/rpc/my_bid_calendar') return calendar();
  if (path === '/rest/v1/rpc/bid_days_off_overview') return withCard ? [{ ...calendar(), owner: { name: '長部一輝', weekdays: [0] } }] : [];
  if (path === '/rest/v1/rpc/read_dashboard_cached') return cached[body.p_name] ?? null;
  if (path === '/rest/v1/rpc/read_card_payment_info') return { bills: [], transfers: [] };
  if (path === '/rest/v1/rpc/admin_amazon_removal_tasks' || path === '/rest/v1/rpc/receipt_overdue_report_items') return [];
  if (path === '/rest/v1/extension_installs') return ['見本のPC1', '見本のPC2'].map((label, n) => ({ install_id: 'i' + n, version: '0.1.117', update_result: null, update_files: null, platform: 'Windows', staff_id: 'staff-aa', verified_version: '0.1.117', verified_at: new Date().toISOString(), label, first_seen_at: new Date().toISOString(), last_seen_at: new Date().toISOString(), version_since: new Date().toISOString(), staff: { code: 'AA', name: '長部一輝' } }));
  if (path === '/rest/v1/rpc/save_my_bid_days_off') { saved.push(body); months[body.p_month] = { days: body.p_days, sent_at: '2026-12-29T11:00:00Z' }; return calendar(); }
  if (path === '/functions/v1/public-bid-catalog') { const row = n => ({ selection: '見本の型番' + n, model: 'MIHON-' + n, asin: 'B0MIHON00' + n, maker: '見本', amazonPrice: 30000, rotation: '中', stock: 1, highTargetCost: false, errors: [], accessories: [] }); return { bd: [row(1), row(2)], monitor: [row(3)], issues: [] }; }
  if (path === '/rest/v1/rpc/read_resource_snapshot') return { rows: [], ids: [], fingerprints: {}, total: 0, revision: '1' };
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

async function open(width, height, path) {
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
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: width <= 760 ? 2 : 1.5, mobile: width <= 760 });
  const token = ['{"alg":"none"}', JSON.stringify({ sub: user.id, exp: 4102444800 }), 'x'].map(part => Buffer.from(part).toString('base64url')).join('.');
  const session = JSON.stringify({ access_token: token, refresh_token: 'fixture', token_type: 'bearer', expires_in: 3600000, expires_at: 4102444800, user });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('sb-localhost-auth-token', ${JSON.stringify(session)});` });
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
    if (!process.env.SCREENSHOT_LOG) return;
    const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 60 });
    for (let n = 0; n < data.length; n += 4000) console.log(`SHOT ${name}-${width} ${data.slice(n, n + 4000)}`);
  };
  const crop = async (name, query) => {
    const clip = await run(`(() => { const b = document.querySelector('${query}').getBoundingClientRect(); return { x: b.x + scrollX - 8, y: b.y + scrollY - 8, width: b.width + 16, height: b.height + 16, scale: 1 }; })()`);
    const { data } = await send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: true });
    mkdirSync('samples', { recursive: true }); writeFileSync(`samples/${name}.png`, Buffer.from(data, 'base64'));
  };
  const picture = async (name, full) => {
    if (full) { // 全体が1枚に入る高さにしてから撮る
      const scale = await run(`Number(document.documentElement.style.zoom) || 1`);
      const tall = Math.min(6000, Math.ceil(await run(`Math.max(document.documentElement.scrollHeight, document.body.scrollHeight)`)));
      console.log(name, 'height', tall, 'zoom', scale);
      await send('Emulation.setDeviceMetricsOverride', { width, height: tall, deviceScaleFactor: width <= 760 ? 2 : 1.5, mobile: width <= 760 });
      await sleep(900);
    }
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    mkdirSync('samples', { recursive: true }); writeFileSync(`samples/${name}.png`, Buffer.from(data, 'base64'));
  };
  return { crop, picture, run, until, press, shot, problems, close: () => socket.close() };
}
const button = (scope, text) => `[...document.querySelectorAll('${scope} button')].find(b => b.getClientRects().length && b.textContent.trim().startsWith('${text}'))`;
const day = label => `document.querySelector('.bid-days-off-calendar button[aria-label^="${label}"]')`;

try {
  await Promise.all([build('delivery'), build('admin'), new Promise(done => server.listen(port, done))]);
  for (const [device, width, height] of [['phone', 390, 844], ['pc', 1440, 900]]) {
    app = 'delivery'; today = '2026-12-29'; months = { '2026-12': { days: [], sent_at: '2026-12-01T01:00:00Z' }, '2027-01': { days: [], sent_at: null } };
    const page = await open(width, height, '/');
    await page.press('入札計算ツール', button('.app-navigation-bar nav', '入札計算ツール'));
    await page.until('計算ツール', `document.querySelector('.bid-calculator-frame')?.getBoundingClientRect().height > 300`);
    await sleep(2500); await page.picture('calculator-' + device);
    await page.press('作業日のタブ', button('.delivery-stock-navigation', '作業日'));
    await page.until('カレンダー', day('1月6日（水）')); await sleep(400); await page.picture('workdays-first-' + device);
    await page.press('6日', day('1月6日（水）')); await page.press('15日', day('1月15日（金）')); await sleep(400); await page.picture('workdays-off-' + device);
    page.close();
    app = 'admin'; months['2027-01'] = { days: ['2027-01-06', '2027-01-15'], sent_at: '2026-12-29T11:00:00Z' };
    for (const card of [false, true]) {
      withCard = card;
      const board = await open(width, height, '/');
      await board.until('ダッシュボード', `document.querySelector('.sales-summary-card') && document.querySelector('.payout-due-table') && document.querySelector('.sales-chart')`);
      if (card) await board.until('作業日', `document.querySelector('.bid-days-off-card')`);
      await sleep(1500); mkdirSync('samples', { recursive: true });
      if (card) writeFileSync(`samples/styles-${device}.json`, JSON.stringify(await board.run(`(() => { const pick = e => { if (!e) return null; const c = getComputedStyle(e); return [c.fontSize, c.fontWeight, c.color, c.lineHeight, c.padding, c.margin, c.fontFamily.slice(0, 20)].join(' | '); };
        const box = e => { const c = getComputedStyle(e); return [c.padding, c.borderRadius, c.borderTopWidth, c.borderTopColor, c.backgroundColor, c.boxShadow].join(' | '); }; const out = {};
        for (const [n, q] of [['作業日', '.bid-days-off-card'], ['日別売上', '.daily-sales'], ['稼働', '.workload-card'], ['今月仕入', '.purchase-summary-card'], ['月次推移', '.monthly-trend-card']]) { const e = document.querySelector(q); out[n] = e && { 枠: box(e), 見出し: pick(e.querySelector('h3')), 説明: pick(e.querySelector('.dashboard-scope-legend')), 表の見出し: pick(e.querySelector('thead th')), 行の見出し: pick(e.querySelector('tbody th')), 本文: pick([...e.querySelectorAll('tbody td')].find(td => !td.colSpan || td.colSpan === 1)) }; }
        return out; })()`), null, 1));
      if (card) await board.run(`(() => { const c = document.querySelector('.bid-days-off-card'); c.style.outline = '6px solid #e0302a'; c.style.outlineOffset = '3px'; c.scrollIntoView = () => {}; })()`);
      await board.picture('dashboard-' + (card ? 'after-' : 'before-') + device, true);
      if (card) console.log(device, JSON.stringify(await board.run(`(() => { const o = {}; for (const c of document.querySelectorAll('.card')) { const b = c.getBoundingClientRect(); if (b.width) o[(c.querySelector('h3')?.textContent ?? c.className).slice(0, 14)] = [b.x, b.y, b.width, b.height].map(Math.round); } return o; })()`)));
      if (card) { const all = {}; const read = () => board.run(`['.invoice-tasks', '.payout-summary-card', '.bid-days-off-card'].map(q => Math.round(document.querySelector(q).getBoundingClientRect().bottom))`);
        all.そのまま = await read();
        for (const q of ['.payout-summary-card', '.bid-days-off-card']) { await board.run(`(() => { const p = document.createElement('div'); p.id = 'pad'; p.style.height = '900px'; document.querySelector('${q}').append(p); })()`); await sleep(200); all[q] = await read(); await board.run(`document.getElementById('pad').remove()`); }
        await board.run(`document.querySelectorAll('.payout-summary-card details').forEach(d => { d.open = false; })`); await sleep(200); all.内訳を閉じた = await read();
        writeFileSync(`samples/bottoms-${device}.json`, JSON.stringify(all)); }
      board.close();
    }
    for (const [name, now, value] of [['12', '2026-12-29', months], ['01', '2027-01-04', { '2027-01': months['2027-01'], '2027-02': { days: [], sent_at: null } }]]) {
      today = now; months = value; withCard = true;
      const board = await open(width, height, '/');
      await board.until('作業日', `document.querySelector('.bid-days-off-card') && document.querySelector('.sales-chart')`); await sleep(1200);
      await board.crop('card-' + name + '-' + device, '.bid-days-off-card'); board.close();
    }
  }
  app = 'admin'; withCard = true; today = '2027-03-10'; const measured = {};
  months = { '2027-03': { days: [], sent_at: '2027-03-01T03:30:00Z' }, '2027-05': { days: ['2027-05-03', '2027-05-28', '2027-05-31'], sent_at: '2027-04-28T12:30:00Z' } };
  for (const [width, height] of [[360, 740], [375, 740], [390, 844], [1024, 800], [1280, 900], [1440, 900], [1920, 1080]]) {
    const board = await open(width, height, '/');
    await board.until('作業日', `document.querySelector('.bid-days-off-card')`); await sleep(900);
    const seen = await board.run(`(() => { const card = document.querySelector('.bid-days-off-card'), edge = card.getBoundingClientRect().right;
      const rows = e => { const range = document.createRange(); range.selectNodeContents(e); return new Set([...range.getClientRects()].filter(b => b.width).map(b => Math.round(b.bottom / 6))).size; };
      return { lines: [...card.querySelectorAll('.bid-day-line')].map(e => new Set([...e.children].map(h => Math.round(h.getBoundingClientRect().top))).size), halves: [...card.querySelectorAll('.bid-day-half')].map(rows), sent: [...card.querySelectorAll('.bid-sent-at')].map(rows),
        inside: [...card.querySelectorAll('.bid-day-half, .bid-sent-at')].every(e => { const t = e.closest('td').getBoundingClientRect(); return e.getBoundingClientRect().right <= t.right + 1 && t.right <= edge; }), sizes: [...new Set([...card.querySelectorAll('.bid-day-half')].map(e => getComputedStyle(e).fontSize))] }; })()`);
    measured[width] = { ...seen, boxes: await board.run(`[...document.querySelectorAll('.bid-days-off-card td, .bid-days-off-card .bid-day-half, .bid-days-off-card')].map(e => { const b = e.getBoundingClientRect(); return e.className + ':' + [b.left, b.right].map(Math.round); })`) };
    await board.crop('many-' + width, '.bid-days-off-card'); board.close();
  }
  writeFileSync('samples/many.json', JSON.stringify(measured));
} finally {
  chrome.kill(); server.close(); server.closeAllConnections();
}
