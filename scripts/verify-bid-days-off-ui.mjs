// 2026-12-29：入札作業日。ビルドした2つのアプリを本物のChromeで開き、
// 納品アプリ（スマホ幅・パソコン幅）で日を押して送れること、管理アプリのダッシュボードに出ることを確かめる。
// 接続先はこの中で立てる作り物だけ（本番のデータベースには触れない）。見た目は SCREENSHOT_LOG=1 で記録に出す。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
let app = 'delivery', me = 'delivery', saved = [], overview = null, invoice = null, submitted = [];
// 2026-12-30：12月は実際に作業した日が決まっている月（21・23・25・28日）。
const december = { days: [], sent_at: null, worked: ['2026-12-21', '2026-12-23', '2026-12-25', '2026-12-28'], recorded_through: '2026-12-31' };
const months = { '2026-12': { days: [], sent_at: null }, '2027-01': { days: [], sent_at: null } };
const calendar = () => ({ staff_id: 'staff-mm', staff_name: '株式会社吉光', today: '2026-12-29', weekdays: [1, 3, 5], started_on: '2026-12-21', months: Object.entries(overview ?? months).map(([month, value]) => ({ month, ...value })) });
function database(url, body) {
  const path = url.pathname;
  if (path === '/auth/v1/user') return user;
  if (path === '/rest/v1/profiles') return [{ staff_id: people[me].id }];
  if (path === '/rest/v1/staff') return [people[me]];
  if (path === '/rest/v1/rpc/my_bid_calendar') return calendar();
  if (path === '/rest/v1/rpc/bid_days_off_overview') return [{ ...calendar(), owner: { name: '長部一輝', weekdays: [0] } }];
  if (path === '/rest/v1/rpc/save_my_bid_days_off') { saved.push(body); months[body.p_month] = { days: body.p_days, sent_at: '2026-12-29T11:00:00Z' }; return calendar(); }
  if (path === '/rest/v1/rpc/read_resource_snapshot') return { rows: [], ids: [], fingerprints: {}, total: 0, revision: '1' };
  // 請求書の画面（作り物の1か月分）
  if (path === '/rest/v1/delivery_invoice_profiles') return [{ staff_id: 'staff-mm', unit_price: 500, enabled: true, details: { issuer_name: '株式会社吉光', recipient: '見本', bank: '見本銀行', branch: '見本', account_number: '', holder: '見本' }, staff: { code: 'MM', roster_order: 1, is_active: true } }];
  if (path === '/rest/v1/delivery_invoices') return invoice ? [invoice] : [];
  if (path === '/rest/v1/delivery_invoice_approvals') return [];
  if (path === '/rest/v1/rpc/prepare_delivery_invoice') return { profile: { issuer_name: '株式会社吉光', recipient: '見本' }, lines: [], subtotal: 0, tax_percent: 0 };
  if (path === '/rest/v1/rpc/bid_invoice_days') return body.p_month === '2026-12' ? { planned: ['21', '23', '25', '28', '30'].map(day => `2026-12-${day}`), worked: december.worked, recorded_through: december.recorded_through }
    : { planned: ['04', '06', '08', '11', '13', '15', '18', '20', '22', '25', '27', '29'].map(day => `2027-01-${day}`), worked: null, recorded_through: null };
  if (path === '/rest/v1/rpc/submit_invoice_documents') {
    submitted.push(body);
    const total = body.p_extras.reduce((sum, line) => sum + line.unit_price * line.quantity, 0);
    invoice = { id: 'invoice', staff_id: 'staff-mm', billing_month: body.p_month, issued_on: body.p_issued, version: 1, note: '', extras: body.p_extras, total, snapshot: { profile: { issuer_name: '株式会社吉光', recipient: '見本' }, lines: [], extras: body.p_extras, subtotal: total, tax_percent: 0 } };
    return { invoice, receipt_version: null };
  }
  if (path === '/rest/v1/rpc/staff_bid_report_days') return [];
  if (path === '/rest/v1/invoice_receipts' || path === '/rest/v1/outsourced_amazon_accounts') return [];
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
const day = label => `document.querySelector('.bid-days-off-calendar button[aria-label^="${label}"]')`;

try {
  await Promise.all([build('delivery'), build('admin'), new Promise(done => server.listen(port, done))]);
  for (const [width, height] of [[360, 740], [390, 844], [1280, 900]]) {
    for (const key of Object.keys(months)) months[key] = { days: [], sent_at: null };
    saved = [];
    const page = await open(width, height, '/');
    await page.press('入札計算ツール', button('.app-navigation-bar nav', '入札計算ツール'));
    await page.until('計算ツール', `document.querySelector('.bid-calculator-frame')?.getBoundingClientRect().height > 300`);
    assert.equal(await page.run(`document.querySelectorAll('.app-navigation-bar nav button').length`), 4, '下のメニューは増やさない');
    await page.shot('0-calculator');
    await page.press('作業日のタブ', button('.delivery-stock-navigation', '作業日'));
    await page.until('最初は全部が作業日', `document.querySelectorAll('.bid-days-off-calendar button[aria-pressed="true"]').length === 13`);
    await page.until('1月のカレンダー', day('1月6日（水）'));
    assert.equal(await page.run(`document.querySelectorAll('.bid-days-off-calendar button').length`), 13, '月・水・金だけが押せる');
    await page.shot('1-open');
    const size = await page.press('6日', day('1月6日（水）'));
    // パソコン幅は画面全体が縮むので（1280pxで約2/3）、指で押すスマホ幅だけ44px以上にする。
    assert(size.h >= (width <= 760 ? 44 : 36) && size.w >= 36, `幅${width}：日のボタンが小さすぎます ${JSON.stringify(size)}`);
    await page.press('8日', day('1月8日（金）'));
    await page.until('選んだ日', `document.querySelector('.bid-days-off-summary').textContent === '1月の作業日：11日作業しない日：6日（水）、8日（金）'`);
    const sendButton = await page.press('送る', button('.bid-days-off', '1月の作業日を送る'));
    const table = await page.run(`document.querySelector('.bid-days-off-calendar').getBoundingClientRect().width`);
    assert(sendButton.w > table * 0.95, `幅${width}：送るボタンが横いっぱいになっていません ${sendButton.w} / ${table}`);
    await page.until('送った知らせ', `document.querySelector('.bid-days-off-done')?.textContent === '1月の作業日を送りました。'`);
    assert.deepEqual(saved, [{ p_month: '2027-01', p_days: ['2027-01-06', '2027-01-08'] }]);
    assert(await page.run(`${button('.bid-days-off', '送信済み')}?.disabled`), '同じ内容は二度送れない');
    await page.shot('2-sent');
    // あとから変更する
    await page.press('8日を戻す', day('1月8日（金）'));
    await page.press('変更を送る', button('.bid-days-off', '変更を送る'));
    await page.until('変更した', `document.querySelector('.bid-days-off-done')`);
    assert.deepEqual(saved[1], { p_month: '2027-01', p_days: ['2027-01-06'] });
    // 全部作業する月。過ぎた日は押せない。
    assert.equal(await page.run(`document.querySelectorAll('.bid-days-off-months button').length`), 2, '今月と来月だけ');
    await page.press('12月', button('.bid-days-off-months', '12月'));
    await page.until('12月28日は押せない', `${day('12月28日（月）')}?.disabled && !${day('12月30日（水）')}.disabled`);
    await page.press('そのまま送る', button('.bid-days-off', '12月の作業日を送る'));
    await page.until('12月を送った', `document.querySelector('.bid-days-off-done')?.textContent === '12月の作業日を送りました。'`);
    assert.deepEqual(saved[2], { p_month: '2026-12', p_days: [] });
    assert(await page.run('document.documentElement.scrollWidth <= innerWidth'), `幅${width}：横にはみ出しています`);
    assert.deepEqual(page.problems, [], `幅${width}：画面で例外が出ました`);
    await page.press('計算ツールに戻る', button('.delivery-stock-navigation', '計算ツール'));
    await page.until('計算ツールに戻った', `document.querySelector('.bid-calculator-frame')?.getBoundingClientRect().height > 300 && !document.querySelector('.bid-days-off')?.getClientRects().length`);
    page.close();
    const linked = await open(width, height, '/#bid-work-days');
    await linked.until('LINEから直接開く', `document.querySelector('.bid-days-off-calendar')`);
    linked.close();
    console.log(`PASS 納品アプリ 幅${width}`);
  }
  // 2026-12-30：請求書。実際に作業した日が最初のチェックになり、スマホでも枠からはみ出さない。予定のまま送らないように確かめる。
  const tick = date => `document.querySelector('input[aria-label="${date}を作業日にする"]')`;
  const ticked = `[...document.querySelectorAll('.invoice-auction-calendar input[type=checkbox]:checked')].map(e => e.getAttribute('aria-label').slice(0, 10)).join()`;
  for (const [width, height] of [[320, 640], [360, 740], [402, 874], [768, 1024], [1280, 900]]) {
    invoice = null; submitted = []; me = 'delivery';
    let page = await open(width, height, '/', '2026-12-30T14:14:00+09:00');
    const inside = async label => {
      const seen = await page.run(`(() => { const card = document.querySelector('.invoice-workspace').getBoundingClientRect(), table = document.querySelector('.invoice-auction-calendar'); const parts = [table, ...table.querySelectorAll('td, label, input, .invoice-auction-price, .invoice-auction-planned')].filter(e => e.getClientRects().length).map(e => e.getBoundingClientRect());
        const cells = [...table.querySelectorAll('td')].every(td => { const b = td.getBoundingClientRect(); return [...td.querySelectorAll('label, .invoice-auction-price, .invoice-auction-planned')].every(e => e.getBoundingClientRect().right <= b.right + 1); });
        const cut = [...table.querySelectorAll('.invoice-auction-price input')].some(e => e.scrollWidth > e.clientWidth);
        return { cut, right: Math.round(Math.max(...parts.map(b => b.right))), card: Math.round(card.right), cells, page: document.documentElement.scrollWidth <= innerWidth }; })()`);
      assert(seen.right <= seen.card && seen.cells && seen.page && !seen.cut, `幅${width}：${label}で表が枠からはみ出しています ${JSON.stringify(seen)}`);
    };
    await page.press('請求書', button('.app-navigation-bar nav', '請求書・領収書'));
    await page.until('12月の4日', `${ticked} === '2026-12-21,2026-12-23,2026-12-25,2026-12-28'`);
    await page.until('8,000円', `document.querySelector('.invoice-auction-workdays').textContent.includes('作業日：4日　作業日分：¥8,000')`);
    assert.equal(await page.run(`document.querySelectorAll('.invoice-auction-planned').length`), 0, '実際の日が決まった日に「予定」は出さない');
    await inside('12月');
    await page.run(`document.querySelector('.invoice-auction-workdays').scrollIntoView({ block: 'center' })`); await sleep(200); await page.shot('4-invoice');
    // 1つ外して、別の日を付けて送る。送る前に日付を見せて確かめる。
    await page.run(`window.asked = []; window.confirm = text => { window.asked.push(text); return window.asked.length > 1; }`);
    await page.press('28日を外す', tick('2026-12-28'));
    await page.press('30日を付ける', tick('2026-12-30'));
    await page.until('送るボタン', `!document.querySelector('.invoice-send-button').disabled`);
    await page.press('やめる', `document.querySelector('.invoice-send-button')`); await sleep(200);
    assert.equal(submitted.length, 0, '「いいえ」なら送らない');
    await page.press('送る', `document.querySelector('.invoice-send-button')`);
    await page.until('送った', `document.body.textContent.includes('請求書を送信しました。')`);
    assert.equal(await page.run('window.asked[1]'), '入札作業日は4日（12/21、12/23、12/25、12/30）です。実際に作業した日と合っていますか？');
    assert.deepEqual(submitted[0].p_extras.map(line => [line.date, line.description, line.unit_price]), ['21', '23', '25', '30'].map(day => [`2026-12-${day}`, 'ヤフオク入札作業日', 2000]));
    assert.deepEqual(page.problems, [], `幅${width}：請求書で例外が出ました`);
    page.close();
    // 1月の途中：来ていない日は「予定」と出るだけで、金額に入らない。いちばん長い金額でもはみ出さない。
    invoice = null;
    page = await open(width, height, '/', '2027-01-20T10:00:00+09:00');
    await page.press('請求書', button('.app-navigation-bar nav', '請求書・領収書'));
    await page.until('1月の予定', `${ticked} === '2027-01-04,2027-01-06,2027-01-08,2027-01-11,2027-01-13,2027-01-15,2027-01-18,2027-01-20' && document.querySelectorAll('.invoice-auction-planned').length === 4`);
    await inside('1月'); await page.run(`document.querySelector('.invoice-auction-workdays').scrollIntoView({ block: 'center' })`); await sleep(200); await page.shot('5-invoice-plan');
    page.close();
    // 管理者：同じ請求書と、作業日のタブ（見るだけ）。今日の分には、連絡がないというお知らせを出さない。
    me = 'admin'; overview = { '2026-12': december, '2027-01': { days: ['2027-01-01'], sent_at: '2026-12-29T21:34:00Z', worked: null, recorded_through: null } };
    page = await open(width, height, '/#bid-calculator', '2026-12-30T14:14:00+09:00');
    await page.press('作業日のタブ', button('.delivery-stock-navigation', '作業日'));
    await page.until('だれの作業日か', `document.querySelector('.bid-days-off-person')?.textContent.includes('株式会社吉光')`);
    await page.press('12月', button('.bid-days-off-months', '12月'));
    await page.until('12月の実際の日', `document.querySelector('.bid-days-off-summary').textContent.startsWith('12月の作業日：4日') && document.querySelectorAll('.bid-days-off-calendar button[aria-pressed="true"]').length === 4`);
    assert(await page.run(`[...document.querySelectorAll('.bid-days-off-calendar button')].every(b => b.disabled) && !document.querySelector('.bid-days-off-send')`), '管理者は見るだけ');
    await page.shot('6-admin-days');
    await page.press('請求書', button('.app-navigation-bar nav', '請求書・領収書'));
    await page.until('管理者の請求書', `${ticked} === '2026-12-21,2026-12-23,2026-12-25,2026-12-28' && document.querySelector('.invoice-bid-check')?.textContent.includes('すべて一致')`);
    await inside('管理者の12月'); await page.run(`document.querySelector('.invoice-auction-workdays').scrollIntoView({ block: 'center' })`); await sleep(200); await page.shot('7-admin-invoice');
    assert.deepEqual(page.problems, [], `幅${width}：管理者の画面で例外が出ました`);
    page.close(); overview = null;
    console.log(`PASS 請求書と管理者の作業日 幅${width}`);
  }
  // 12月は上の納品アプリの確認で送信済みになっているので、「まだ届いていない」に戻す
  app = 'admin'; me = 'admin'; months['2026-12'] = { days: [], sent_at: null }; months['2027-01'] = { days: ['2027-01-06', '2027-01-08'], sent_at: '2026-12-29T11:00:00Z' };
  for (const [width, height] of [[390, 844], [1280, 900]]) {
    const page = await open(width, height, '/?taskKind=bid_days_off');
    await page.until('作業日', `document.querySelector('.bid-days-off-card')?.textContent.includes('1・4・11・13・15・18・20・22・25・27・29日計11日12/29 20:00に届きました3・6・8・10・17・24・31日')`);
    assert(await page.run(`document.querySelector('.bid-days-off-card').textContent.includes('12月まだ届いていません6・13・20・27日')`));
    const box = await page.run(`(() => { const card = document.querySelector('.bid-days-off-card'), b = card.getBoundingClientRect(); const over = [...document.querySelectorAll('.management-dashboard .card')].filter(o => o !== card && !card.contains(o)).some(o => { const c = o.getBoundingClientRect(); return c.width && c.left < b.right - 1 && c.right > b.left + 1 && c.top < b.bottom - 1 && c.bottom > b.top + 1; }); return { width: b.width, over }; })()`);
    assert((width <= 760 ? box.width > width * 0.8 : box.width > width * 0.25 && box.width < width * 0.4) && !box.over, `幅${width}：管理アプリのカードの置き場所がおかしいです ${JSON.stringify(box)}`);
    assert(!(await page.run(`document.querySelector('.bid-days-off-card').textContent`)).includes('担当'), '担当の行は出さない');
    assert.equal(await page.run(`document.querySelector('.bid-days-off-card h3').textContent`), '入札作業日');
    const names = await page.run(`[...document.querySelectorAll('.bid-days-off-card thead th')].slice(1).map(e => e.textContent)`);
    assert.deepEqual(names, ['MM 株式会社吉光', 'AA 長部 一輝'], '見出しは人の名前');
    if (width > 760) {
      // 3列の下の線がそろう：右の列がいちばん長いとき、真ん中の列がいちばん長いとき、左だけのとき
      const bottoms = () => page.run(`['.invoice-tasks', '.payout-summary-card', '.bid-days-off-card'].map(q => Math.round(document.querySelector(q).getBoundingClientRect().bottom))`);
      const level = async label => { await sleep(200); const all = await bottoms(); assert(Math.max(...all) - Math.min(...all) <= 1, `${label}：3列の下がそろっていません ${all}`); };
      await level('そのまま');
      await page.run(`(() => { const pad = document.createElement('div'); pad.id = 'pad'; pad.style.height = '900px'; document.querySelector('.payout-summary-card').append(pad); })()`); await level('真ん中が長い');
      await page.run(`document.getElementById('pad').remove()`);
      await page.run(`(() => { const pad = document.createElement('div'); pad.style.height = '900px'; document.querySelector('.bid-days-off-card').append(pad); pad.id = 'pad'; })()`); await level('右が長い');
      await page.run(`document.getElementById('pad').remove()`);
    }
    await sleep(500); await page.shot('3-admin');
    assert.deepEqual(page.problems, [], `幅${width}：管理アプリで例外が出ました`);
    page.close();
    // 実際に作業した日が決まった月は、その日を出す。
    overview = { '2026-12': { ...december }, '2027-01': { days: ['2027-01-01'], sent_at: '2026-12-29T21:34:00Z', worked: null, recorded_through: null } };
    const recorded = await open(width, height, '/');
    await recorded.until('12月の実際の日', `document.querySelector('.bid-days-off-card')?.textContent.includes('12月21・23・25・28日計4日実際に作業した日')`);
    await recorded.run(`document.querySelector('.bid-days-off-card').scrollIntoView({ block: 'center' })`); await sleep(600); await recorded.shot('8-dashboard');
    recorded.close(); overview = null;
    console.log(`PASS 管理アプリ 幅${width}`);
  }
  // 担当の日がいちばん多い月（14日分）でも、パソコン幅は1行、入らない幅はちょうど半分ずつの2行。文字の大きさは変えない。
  overview = { '2027-03': { days: [], sent_at: '2027-03-01T03:30:00Z' }, '2027-05': { days: ['2027-05-03', '2027-05-28', '2027-05-31'], sent_at: '2027-04-28T12:30:00Z' } };
  for (const [width, height] of [[375, 740], [390, 844], [1024, 800], [1280, 900], [1440, 900], [1920, 1080]]) {
    const page = await open(width, height, '/');
    await page.until('14日分', `document.querySelector('.bid-days-off-card')?.textContent.includes('1・3・5・8・10・12・15・17・19・22・24・26・29・31日計14日')`);
    await sleep(300);
    const seen = await page.run(`(() => { const card = document.querySelector('.bid-days-off-card'), edge = card.getBoundingClientRect().right;
      const rows = e => { const range = document.createRange(); range.selectNodeContents(e); return new Set([...range.getClientRects()].filter(b => b.width).map(b => Math.round(b.bottom / 6))).size; };
      return { lines: [...card.querySelectorAll('.bid-day-line')].map(e => new Set([...e.children].map(h => Math.round(h.getBoundingClientRect().top))).size), halves: [...card.querySelectorAll('.bid-day-half')].map(rows), sent: [...card.querySelectorAll('.bid-sent-at')].map(rows),
        inside: [...card.querySelectorAll('.bid-day-half, .bid-sent-at')].every(e => { const t = e.closest('td').getBoundingClientRect(); return e.getBoundingClientRect().right <= t.right + 4 && t.right <= edge; }), sizes: [...new Set([...card.querySelectorAll('.bid-day-half')].map(e => getComputedStyle(e).fontSize))] }; })()`);
    const narrow = width >= 1024 && width < 1280; // 半分でも入らない幅は、枠に収まることだけを見る
    assert(seen.inside && seen.lines.length === 4 && (narrow || seen.lines.every((n, i) => n === 1 || (width < 1280 && n <= (i === 3 ? 3 : 2)))) && (narrow || seen.halves.every(n => n === 1)) && seen.sent.every(n => n === 1) && seen.sizes.length === 1, `幅${width}：日にちの折り返し方が違います ${JSON.stringify(seen)}`);
    page.close();
    console.log(`PASS 日にちの行 幅${width} ${JSON.stringify(seen.lines)}`);
  }
} finally {
  chrome.kill(); server.close(); server.closeAllConnections();
  await sleep(300);
  try { rmSync(work, { recursive: true, force: true }); } catch { /* Chrome の片付けが遅れても、確認の結果は変わらない */ }
}
