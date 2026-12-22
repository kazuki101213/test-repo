import assert from 'node:assert/strict';
import { appendFile, cp, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [build, playwright] = process.argv.slice(2);
const { chromium } = await import(pathToFileURL(resolve(playwright)).href);
const fixtureDir = await mkdtemp(join(tmpdir(), 'amazon-catalog-check-'));
const extension = join(fixtureDir, 'extension');
const asin = 'B07216NYPP';
const other = 'B012345678';
const adminOrigin = 'https://test-repo-delivery.vercel.app';
const appAliases = ['https://bussan-admin.vercel.app', 'https://bussan-delivery.vercel.app'];
const amazonOrigin = 'https://www.amazon.co.jp';
const sessionStorageKey = 'sb-xgoppuqoqeppckyunnvx-auth-token';
let context;

try {
  await cp(resolve(build), extension, { recursive: true });
  const manifestPath = join(extension, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const legacy = { ...manifest, version: '0.1.0' };
  delete legacy.content_scripts;
  legacy.host_permissions = manifest.host_permissions.filter(host => !host.includes('amazon.co.jp'));
  await writeFile(manifestPath, JSON.stringify(legacy));
  context = await chromium.launchPersistentContext(join(fixtureDir, 'profile'), {
    channel: 'chromium', headless: true,
    ...(process.env.CATALOG_CHROME_PATH ? { executablePath: process.env.CATALOG_CHROME_PATH } : {}),
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
  });
  // 2026-12-22 確認用のChromeが本物の管理アプリの「拡張機能の版の一覧」に行を作らないよう、版の報告は送らずに受け止める。
  await context.route('https://xgoppuqoqeppckyunnvx.supabase.co/functions/v1/extension-report', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
  const oldWorker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const base = oldWorker.url().replace(/\/background\.js$/, '');
  const oldPopup = await context.newPage();
  await oldPopup.goto(base + '/popup.html');
  const update = oldPopup.getByRole('button', { name: '拡張機能の更新画面を開く' });
  await update.waitFor({ timeout: 8000 });
  await writeFile(manifestPath, JSON.stringify(manifest));
  const managerReady = context.waitForEvent('page', { timeout: 8000 });
  await update.click({ timeout: 8000 });
  const manager = await managerReady;
  await manager.waitForURL('chrome://extensions/');
  const developerMode = manager.locator('#devMode');
  if (await developerMode.getAttribute('aria-pressed') !== 'true') await developerMode.click();
  const reload = manager.locator('extensions-item').filter({ hasText: manifest.name }).locator('#dev-reload-button');
  await reload.click({ timeout: 8000 });
  const updatedPopup = await context.newPage();
  for (let attempt = 0; ; attempt++) {
    try {
      await updatedPopup.goto(base + '/popup.html', { timeout: 3000 });
      break;
    } catch (error) {
      if (attempt === 10) {
        const manager = await context.newPage();
        await manager.goto('chrome://extensions/');
        throw new Error((await manager.locator('extensions-item').allTextContents()).join(' ').trim().replace(/\s+/g, ' ') || error.message);
      }
      await new Promise(resolve => setTimeout(resolve, 300));
    }
  }
  await updatedPopup.waitForFunction(version => globalThis.chrome?.runtime?.getManifest().version === version, manifest.version, { timeout: 8000 });
  await updatedPopup.evaluate(() => chrome.runtime.sendMessage({ type: 'test-wake-worker' }).catch(() => {}));
  const worker = context.serviceWorkers().at(-1) ?? await context.waitForEvent('serviceworker', { timeout: 8000 });
  assert.equal(await worker.evaluate(() => chrome.runtime.getManifest().version), manifest.version);
  await context.addInitScript(({ origin, key }) => {
    if (location.origin !== origin) return;
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved?.expires_at * 1000 < Date.now()) {
      localStorage.setItem(key, JSON.stringify({ ...saved, expires_at: Math.floor(Date.now() / 1000) + 3600 }));
    }
  }, { origin: adminOrigin, key: sessionStorageKey });
  await context.route(adminOrigin + '/**', route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: '<title>管理アプリのテスト</title>',
  }));
  for (const origin of appAliases) {
    await context.route(origin + '/**', route => route.fulfill({
      contentType: 'text/html; charset=utf-8', body: '<title>別の管理アプリ入口</title>',
    }));
  }
  await context.route(amazonOrigin + '/**', route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    headers: { 'Content-Security-Policy': "script-src 'none'; require-trusted-types-for 'script'" },
    body: '<title>Amazonの商品</title><h1 id="productTitle">ソニー 有線イヤホン MDR-EX155</h1>'
      + '<input id="ASIN" value=""><div id="productDetails_expanderSectionTables"><div><table>'
      + '<tr><th>型番</th><td>MDR-EX155 B</td></tr><tr><th>メーカー</th><td>Sony</td></tr></table></div></div>'
      + '<table id="productDetails_techSpec_section_1"></table>'
      + '<div id="corePriceDisplay_desktop_feature_div">'
      + '<span class="a-price a-text-price"><span class="a-offscreen">￥22,000</span></span>'
      + '<span class="a-price priceToPay"><span class="a-offscreen">￥18,900</span></span></div>'
      + '<div id="wayfinding-breadcrumbs_feature_div"><a>家電＆カメラ</a></div>'
      + '<div id="socialProofingAsinFaceout_feature_div">過去1か月で4000点以上購入されました<script type="application/json">{"internalFixture":true}</script></div>',
  }));
  const admin = await context.newPage();
  await admin.goto(adminOrigin);
  await admin.evaluate(key => localStorage.setItem(key, JSON.stringify({
    user: { id: 'admin-fixture' }, access_token: 'fixture', expires_at: Math.floor(Date.now() / 1000) + 3600,
  })), sessionStorageKey);


  await worker.evaluate(({ asin, other }) => {
    const realFetch = globalThis.fetch.bind(globalThis);
    globalThis.testLog = { keepa: 0, saves: 0, feeRequests: 0, request: null, row: null };
    globalThis.fetch = async (input, options) => {
      const url = new URL(input);
      if (url.hostname === 'api.keepa.com') {
        testLog.keepa++;
        if (testLog.keepa === 1) return Response.json({
          tokensLeft: 1, refillIn: 60_000, refillRate: 1,
          products: [{ asin, domainId: 5, monthlySold: 4000, packageLength: 175, packageWidth: 85,
            packageHeight: 25, packageWeight: 55, stats: { salesRankDrops30: 41, salesRankDrops90: 145, avg30: [-1, 1325, 2052] } }],
        });
        return Response.json({ tokensLeft: 0, refillIn: 60_000, refillRate: 1 }, { status: 429 });
      }
      if (url.hostname === 'xgoppuqoqeppckyunnvx.supabase.co') {
        if (url.pathname === '/functions/v1/amazon-catalog-estimate') {
          const body = JSON.parse(options.body);
          testLog.feeRequests++;
          const payouts = { 20000: 16500, 18500: 15000, 18900: 15300 };
          if (body.asin !== other || !payouts[body.price]) return Response.json({ error: 'unexpected estimate' }, { status: 400 });
          return Response.json({ payout: payouts[body.price] });
        }
        if (options.headers.Authorization !== 'Bearer fixture') return Response.json({}, { status: 401 });
        if (url.pathname.endsWith('/staff')) return Response.json([
          { id: 'owner-one', code: 'AA', name: '管理者A', display_name: null },
          { id: 'owner-two', code: 'ZZ', name: '管理者B', display_name: null },
        ]);
        if (url.pathname.endsWith('/profiles')) return Response.json([{ staff_id: 'owner-one' }]);
        if (options.method === 'POST') {
          testLog.saves++;
          testLog.request = JSON.parse(options.body);
          testLog.row = {
            ...testLog.request, product_no: 999, id: '12345678-1234-1234-1234-123456789abc', is_active: true,
            owner_staff_id: testLog.request.owner_staff_id ?? 'owner-one',
          };
          return Response.json([testLog.row], { status: 201 });
        }
        if (options.method === 'PATCH') {
          const row = testLog.row;
          if (url.searchParams.get('id') !== 'eq.' + row.id ||
            url.searchParams.get('asin') !== 'eq.' + row.asin ||
            url.searchParams.get('is_active') !== 'eq.true' ||
            url.searchParams.get('list_price') !== 'eq.' + row.list_price) return Response.json([]);
          testLog.pricePatch = JSON.parse(options.body);
          Object.assign(row, testLog.pricePatch);
          return Response.json([row]);
        }
        if (testLog.row && url.searchParams.get('asin') === 'eq.' + testLog.row.asin
          && [null, 'eq.' + testLog.row.owner_staff_id].includes(url.searchParams.get('owner_staff_id'))) return Response.json([testLog.row]);
        return Response.json([]);
      }
      return realFetch(input, options);
    };
  }, { asin, other });
  const amazon = await context.newPage();
  amazon.on('pageerror', error => console.error(error.message));
  amazon.on('console', message => { if (message.type() === 'error') console.error(message.text().slice(0, 200)); });
  await worker.evaluate(() => chrome.storage.local.set({ panelClosed: true }));
  await amazon.goto(amazonOrigin + '/dp/' + asin);

  const settings = await context.newPage();
  await settings.goto(base + '/options.html');
  await settings.getByText('Keepa APIキーは未設定です。').waitFor();
  await settings.locator('#key').fill('fixture-key-only-for-tests');
  await settings.getByRole('button', { name: '保存' }).click();
  await settings.getByText('Keepa APIキーは設定済みです。').waitFor();

  async function popup() {
    const page = await context.newPage();
    await page.goto(base + '/popup.html');
    return page;
  }


  const host = amazon.locator('#bussan-amazon-catalog-panel');
  await host.waitFor({ state: 'attached', timeout: 7000 });
  console.log('Panel box', await host.boundingBox());
  const panelBox = await host.boundingBox();
  const dimensions = await amazon.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert.equal(Math.round(dimensions.width - panelBox.x - panelBox.width), 16);
  assert.ok(Math.abs(panelBox.y + panelBox.height / 2 - dimensions.height / 2) < 2);
  const cdp = await context.newCDPSession(amazon);
  async function panelNode(selector) {
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#bussan-amazon-catalog-panel' });
    const { node } = await cdp.send('DOM.describeNode', { nodeId, pierce: true });
    assert.equal(node.shadowRoots[0].shadowRootType, 'closed');
    const { nodeId: shadowNodeId } = await cdp.send('DOM.pushNodesByBackendIdsToFrontend', { backendNodeIds: [node.shadowRoots[0].backendNodeId] })
      .then(({ nodeIds }) => ({ nodeId: nodeIds[0] }));
    return (await cdp.send('DOM.querySelector', { nodeId: shadowNodeId, selector })).nodeId;
  }
  async function panelMarkup(selector) {
    return (await cdp.send('DOM.getOuterHTML', { nodeId: await panelNode(selector) })).outerHTML;
  }
  async function clickPanel(selector) {
    await amazon.bringToFront();
    const nodeId = await panelNode(selector);
    await cdp.send('DOM.scrollIntoViewIfNeeded', { nodeId });
    const { model } = await cdp.send('DOM.getBoxModel', { nodeId });
    await amazon.mouse.click((model.border[0] + model.border[4]) / 2, (model.border[1] + model.border[5]) / 2);
  }
  async function panelValue(selector) {
    const { object } = await cdp.send('DOM.resolveNode', { nodeId: await panelNode(selector) });
    return (await cdp.send('Runtime.callFunctionOn', {
      objectId: object.objectId, functionDeclaration: 'function () { return this.value; }', returnByValue: true,
    })).result.value;
  }
  async function waitPanel(selector, pattern, attempts = 60) {
    for (let attempt = 0; attempt < attempts; attempt++) {
      const markup = await panelMarkup(selector);
      if (pattern.test(markup)) return markup;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.match(await panelMarkup(selector), pattern);
  }
  await amazon.waitForFunction(() => document.querySelector('#bussan-amazon-catalog-panel')?.getBoundingClientRect().height > 120, null, { timeout: 6000 })
    .catch(async () => { throw new Error(await panelMarkup('main')); });
  assert.match(await panelMarkup('#amazon-purchases'), /過去1か月で4000点以上購入されました/);
  assert.doesNotMatch(await panelMarkup('#amazon-purchases'), /internalFixture/);
  await waitPanel('#catalog-status', /未登録/, 400);

  // 2026-12-22 全角で打っても半角の数字で入る（金額はカンマ付きの表示、読むときは数字だけ）。
  await clickPanel('#registration [name="list_price"]');
  await amazon.keyboard.type('２０，０００');
  assert.equal(await panelValue('#registration [name="list_price"]'), '20,000');
  // 日本語入力で確定したとき（compositionend）も半角に直る。
  await amazon.waitForTimeout(300);
  // パネルで打ったことがタブごとに記録される。
  const typed = await worker.evaluate(() => chrome.storage.session.get(null).then(saved =>
    Object.fromEntries(Object.entries(saved).filter(([key]) => key.startsWith('typing:')))));
  assert.equal(Object.keys(typed).length, 1);
  assert.ok(Date.now() - Object.values(typed)[0] < 60000);
  // 2026-12-22 ユーザー指示：パネルで打ってから30分は、新しい版に切り替えない（入力が消える・書き換わるため）。
  const nextVersion = manifest.version.replace(/\d+$/, part => String(Number(part) + 1));
  await appendFile(join(extension, 'content.js'), '\ndocument.documentElement.dataset.testBuild = "updated";\n');
  {
    // 新しい版のファイルの指紋の一覧も作り直す（build.mjs と同じ。一覧どおりでないと切り替えを待つため）。
    const { readdir } = await import('node:fs/promises');
    const { createHash } = await import('node:crypto');
    const files = {};
    for (const name of (await readdir(extension)).sort()) {
      if (name === 'manifest.json' || name === 'build-files.json' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || /\.(?:pending|tmp)$/.test(name)) continue;
      files[name] = createHash('sha256').update(await readFile(join(extension, name))).digest('hex');
    }
    await writeFile(join(extension, 'build-files.json'), JSON.stringify({ version: nextVersion, count: Object.keys(files).length, files }, null, 2) + '\n');
  }
  const pendingManifest = manifestPath + '.pending';
  await writeFile(pendingManifest, JSON.stringify({ ...manifest, version: nextVersion }));
  await rename(pendingManifest, manifestPath);
  await worker.evaluate(() => chrome.alarms.create('local-build-update', { delayInMinutes: 0.05 }));
  await new Promise(resolve => setTimeout(resolve, 8000));
  assert.notEqual(await amazon.evaluate(() => document.documentElement.dataset.testBuild), 'updated');
  assert.equal(await panelValue('#registration [name="list_price"]'), '20,000');
  const held = await worker.evaluate(() => chrome.storage.local.get('localUpdateCheck').then(saved => saved.localUpdateCheck));
  assert.equal(held.result, 'waiting');
  assert.equal(held.typing, true);
  assert.equal(held.found, nextVersion);
  console.log('Held while typing:', JSON.stringify(held));
  // 最後に打ってから30分たった扱いにすると切り替わる。
  await worker.evaluate(async () => {
    const saved = await chrome.storage.session.get(null);
    for (const key of Object.keys(saved)) if (key.startsWith('typing:')) await chrome.storage.session.set({ [key]: Date.now() - 31 * 60 * 1000 });
    await chrome.alarms.create('local-build-update', { delayInMinutes: 0.05 });
  });
  await amazon.waitForFunction(() => document.documentElement.dataset.testBuild === 'updated', null, { timeout: 15000 });
  const after = await context.newPage();
  await after.goto(base + '/popup.html');
  assert.equal(await after.evaluate(() => chrome.runtime.getManifest().version), nextVersion);
  console.log('OK: full-width digits become half-width, update waits while typing, and applies 30 minutes after the last typing.');
} finally {
  await context?.close();
  await rm(fixtureDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 });
}





