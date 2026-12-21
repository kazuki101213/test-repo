import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('./price-mark.js', import.meta.url), 'utf8');
function run(href) {
  const url = new URL(href);
  const store = new Map();
  vm.runInNewContext(code, { location: { hash: url.hash, pathname: url.pathname }, sessionStorage: { setItem: (k, v) => store.set(k, v) } });
  return Object.fromEntries(store);
}

test('在庫の「Amazon」ボタンの目印をASINごとに覚える', () => {
  assert.deepEqual(run('https://www.amazon.co.jp/dp/B0C3G57QRS#bussan-price'), { 'bussan-price-card:B0C3G57QRS': '1' });
  assert.deepEqual(run('https://www.amazon.co.jp/Panasonic/dp/b0c3g57qrs/ref=x#bussan-price'), { 'bussan-price-card:B0C3G57QRS': '1' });
});
test('目印が無ければ何もしない', () => {
  assert.deepEqual(run('https://www.amazon.co.jp/dp/B0C3G57QRS?th=1'), {});
  assert.deepEqual(run('https://www.amazon.co.jp/s?k=x#bussan-price'), {});
});
