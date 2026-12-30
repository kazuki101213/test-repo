// 2026-12-30：Windowsのパソコンで「写真を全部保存」を押すと共有画面が開き、写真を保存できなかった。
// 本物のChromeで、Windows・Androidは8枚ともファイルとして保存されること、iPhone・iPadは共有画面が開くことを確かめる。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ts = createRequire(import.meta.url)('typescript');
const port = 41875, origin = `http://localhost:${port}`;
const work = mkdtempSync(join(tmpdir(), 'photo-save-')), profile = join(work, 'profile');
const sleep = ms => new Promise(done => setTimeout(done, ms));
const binary = [process.env.CHROME_BIN, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium'].find(path => path && existsSync(path));
assert(binary, 'Chromeが見つかりません。CHROME_BIN に場所を入れてください。');
const chrome = spawn(binary, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--no-sandbox',
  '--disable-gpu', '--disable-dev-shm-usage', '--disable-background-networking', '--disable-component-update', '--disable-sync', 'about:blank'], { stdio: 'ignore' });

const helper = ts.transpileModule(readFileSync('packages/shared/src/photoSaveToDevice.ts', 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const page = `<!doctype html><meta charset="utf-8"><button id="save">写真を全部保存</button><script type="module">
import { savePhotosToDevice } from '/helper.js';
window.shared = []; window.result = null;
const files = Array.from({ length: 8 }, (_, n) => new File([new Uint8Array(1000 + n)], '2693_photo_' + (n + 1) + '.jpg', { type: 'image/jpeg' }));
document.getElementById('save').onclick = async () => { try { window.result = await savePhotosToDevice(files, '見本'); } catch (cause) { window.result = cause.name; } };
window.ready = true;</script>`;
const server = createServer((request, response) => {
  const script = request.url === '/helper.js';
  response.writeHead(200, { 'content-type': script ? 'text/javascript' : 'text/html; charset=utf-8' }); response.end(script ? helper : page);
});

const windows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0';
const android = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36';
const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1';
const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15';
const cases = [
  { name: 'Windowsのパソコン', userAgent: windows, platform: 'Win32', touch: 0, expect: 'download' },
  { name: 'タッチ画面のWindows', userAgent: windows, platform: 'Win32', touch: 10, expect: 'download' },
  { name: 'Android', userAgent: android, platform: 'Linux armv81', touch: 5, expect: 'download' },
  { name: 'Mac', userAgent: mac, platform: 'MacIntel', touch: 0, expect: 'download' },
  { name: 'iPhone', userAgent: iphone, platform: 'iPhone', touch: 5, expect: 'share' },
  { name: 'iPad（Macと名乗る）', userAgent: mac, platform: 'MacIntel', touch: 5, expect: 'share' },
  { name: 'iPhoneで時間がたった', userAgent: iphone, platform: 'iPhone', touch: 5, share: 'NotAllowedError', expect: 'press-again' },
  { name: 'iPhoneでやめた', userAgent: iphone, platform: 'iPhone', touch: 5, share: 'AbortError', expect: 'AbortError' },
];

try {
  await new Promise(done => server.listen(port, done));
  const portFile = join(profile, 'DevToolsActivePort');
  const ready = () => existsSync(portFile) && readFileSync(portFile, 'utf8').includes('\n');
  for (let n = 0; n < 600 && !ready() && chrome.exitCode === null; n++) await sleep(100);
  assert(ready(), 'Chromeが立ち上がりませんでした');
  // 保存先はChrome全体で1つなので、1つずつ順番に確かめる。
  for (const [index, test] of cases.entries()) {
    const target = await (await fetch(`http://127.0.0.1:${readFileSync(portFile, 'utf8').split('\n')[0]}/json/new?about:blank`, { method: 'PUT' })).json();
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
    let sequence = 0; const waiting = new Map();
    socket.onmessage = ({ data }) => { const message = JSON.parse(data); if (!message.id) return; const { done, fail } = waiting.get(message.id); waiting.delete(message.id); message.error ? fail(new Error(message.error.message)) : done(message.result); };
    const send = (method, params = {}) => new Promise((done, fail) => { const id = ++sequence; waiting.set(id, { done, fail }); socket.send(JSON.stringify({ id, method, params })); });
    const run = async expression => (await send('Runtime.evaluate', { expression, returnByValue: true })).result.value;
    const until = async (label, check) => { for (let n = 0; n < 150; n++) { if (await check()) return; await sleep(100); } throw new Error(`${test.name}：${label} を待ちましたが出ませんでした`); };
    const folder = join(work, `files-${index}`); mkdirSync(folder);
    await send('Page.enable');
    await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: folder });
    // 端末の名乗り方と、どの端末にも「共有」があること（WindowsのEdge・Chromeも同じ）を作る。
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `
      for (const [key, value] of Object.entries(${JSON.stringify({ userAgent: test.userAgent, platform: test.platform, maxTouchPoints: test.touch })})) Object.defineProperty(navigator, key, { get: () => value });
      Object.defineProperty(navigator, 'canShare', { value: () => true });
      Object.defineProperty(navigator, 'share', { value: async data => { window.shared.push(data.files.length); ${test.share ? `throw new DOMException('見本', '${test.share}');` : ''} } });` });
    await send('Page.navigate', { url: origin });
    await until('画面', () => run('window.ready === true'));
    await run(`document.getElementById('save').click()`);
    await until('結果', () => run('window.result !== null'));
    assert.equal(await run('window.result'), test.expect, test.name);
    assert.equal(await run('window.shared.join()'), test.expect === 'download' ? '' : '8', `${test.name}：共有画面を開く回数`);
    if (test.expect === 'download') {
      const saved = () => readdirSync(folder).filter(name => name.endsWith('.jpg')).sort();
      await until('8枚の保存', () => saved().length === 8);
      assert.deepEqual(saved(), Array.from({ length: 8 }, (_, n) => `2693_photo_${n + 1}.jpg`), test.name);
      saved().forEach((name, n) => assert.equal(readFileSync(join(folder, name)).length, 1000 + n, `${test.name}：${name} の中身`));
    } else assert.deepEqual(readdirSync(folder), [], test.name);
    socket.close();
  }
  const detail = readFileSync('apps/delivery/src/pages/TaskDetail.tsx', 'utf8');
  assert.match(detail, /savePhotosToDevice\(files, /, '納品アプリの保存ボタンがこの決まりを使う');
  assert.doesNotMatch(detail, /navigator\.share/, '共有画面を直接開かない');
  console.log('PASS: パソコンとAndroidは8枚とも保存、iPhoneとiPadは共有画面');
} finally {
  chrome.kill(); server.close();
  await sleep(300); rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
