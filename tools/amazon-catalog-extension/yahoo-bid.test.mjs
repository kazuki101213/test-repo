import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const code = await readFile(new URL('./yahoo-bid.js', import.meta.url), 'utf8');
const context = { __YAHOO_BID_TEST__: true };
context.globalThis = context;
vm.runInNewContext(code, context);
const { parseBidMax, parseCond, parseCheck, parseModel, minBidFrom, isBidOpenButton, surelyOver, pageItem, bidIncrement, nextMinBid } = context.__YAHOO_BID_TEST__;

assert.equal(parseBidMax('#bidmax=7810'), 7810);
assert.equal(parseBidMax('#x=1&bidmax=24710'), 24710);
assert.equal(parseBidMax('#bidmax=0'), null);
assert.equal(parseBidMax('#bidmax=99'), null);
assert.equal(parseBidMax('#bidmax=2000001'), null);
assert.equal(parseBidMax('#bidmax=2000000'), 2000000);
assert.equal(parseBidMax('#bidmax=abc'), null);
assert.equal(parseBidMax('#bidmax=7810abc'), null);
assert.equal(parseBidMax(''), null);
assert.equal(parseBidMax('#other=5'), null);

const enc = encodeURIComponent('【要確認】確認条件：×0.55、送料800円、元箱あり＋500円、消費税別');
assert.equal(parseCond('#bidmax=24710&cond=' + enc), '【要確認】×0.55、送料800円、元箱あり＋500円、消費税別');
assert.equal(parseCond('#bidmax=1&cond=' + encodeURIComponent('×0.65、送料1,144円')), '×0.65、送料1,144円');
assert.ok(code.includes("again(`入札可能 ${yen(max)}`, 'ok')") && code.includes("function over() { pressButton = false; say(`入札NG 上限オーバー ${yen(max)}`, 'warn'); }"));
// 2026-12-09 ユーザー指示：開いたときは小窓を開かない。帯の「入札」を押したときだけ入れる
assert.ok(!/^\s*run\(\);/m.test(code), '開いたときに自動で入札の小窓を開かない');
assert.ok(code.includes("again(`${LABEL} ${yen(max)}`, 'info');"), '開いたときは上限とボタンだけ');
assert.ok(code.includes("button.textContent = '入札'") && code.includes("if (!busy) run();"), 'ボタンを押したときだけ入れる');
assert.equal(parseBidMax('#bidmax=24710&cond=' + enc), 24710);
assert.equal(parseCond('#bidmax=7810'), '');
assert.equal(parseCond('#bidmax=7810&cond=%E0%A4%A'), '');
assert.ok(!/innerHTML/.test(code), '条件は文字として出す（HTMLにしない）');
assert.equal(minBidFrom('入札\n\n9,500円から入札できます\n\n入札額（税抜）'), 9500);
assert.equal(minBidFrom('入札額'), null);

assert.equal(isBidOpenButton('入札する'), true);
assert.equal(isBidOpenButton('値段を上げて入札'), true);
assert.equal(isBidOpenButton(' 再入札する '), true);
assert.equal(isBidOpenButton('今すぐ落札する'), false);
assert.equal(isBidOpenButton('確認する'), false);
assert.equal(isBidOpenButton('入札履歴'), false);
assert.equal(isBidOpenButton('入札者評価制限'), false);
assert.equal(isBidOpenButton('入札を取り消す'), false);
assert.equal(isBidOpenButton('購入手続きへ'), false);

const manifest = JSON.parse(await readFile(new URL('./manifest.json', import.meta.url), 'utf8'));
const entry = manifest.content_scripts.find(c => c.js.includes('yahoo-bid.js'));
assert.deepEqual(entry.matches, ['https://auctions.yahoo.co.jp/jp/auction/*']);
// 「確認する」「入札する」を押すコードがないこと（小窓を開くボタンだけを押す）
assert.ok(!/確認する'\)?\s*\)?\.click|confirm.*\.click/.test(code));
assert.ok(/clicked = true/.test(code), '小窓を開くボタンは1回だけ押す');
assert.ok(/最低額を読めなかった/.test(code), '最低額が読めなければ入れない');
assert.ok(code.includes("'#ffff99'") && code.includes("'#f9cb9c'") && code.includes("'#ffcccc'"), '帯の背景はシートと同じ3色');
assert.ok(code.includes("ok: '#2b8a3e'") && code.includes("warn: '#c92a2a'"), '入札可能＝緑・上限オーバー＝赤の文字');
assert.ok(!/createElement\('div'\)[\s\S]*createElement\('div'\)[\s\S]*createElement\('div'\)/.test(code.slice(code.indexOf('function say'), code.indexOf('const visible'))), '帯は1行（2行目は要確認の「確認：」だけ）');
// 12/9 要確認の2行目
assert.equal(parseCheck('#bidmax=1&cond=x&check=' + encodeURIComponent('底面のしみ（錆か液体跡か）')), '底面のしみ（錆か液体跡か）');
assert.equal(parseCheck('#bidmax=1'), '');
assert.equal(parseCheck('#bidmax=1&check=%E0%A4%A'), '');
assert.ok(code.includes("const check = cond.startsWith('【要確認】') ? parseCheck(location.hash) : '';"), '2行目は要確認のときだけ');
assert.ok(code.includes("second.textContent = '確認：' + check;"), '確認することは文字として出す');
assert.ok(code.includes("'#d9480f'") && code.includes("'#c92a2a'"), '倍率の文字はオレンジ・赤');
assert.ok(code.includes('if (!found && dialogOpen())'), '別の小窓が開いているときはページのボタンを押さない');
assert.ok(code.includes('box-sizing:border-box;white-space:normal'), '長い条件は折り返す');
assert.ok(code.includes('円から入札できます/.test(document.body?.innerText'), '入れ物が無くても入札の小窓の文言で開いていると判断する');
// 12/9 開いた時点の入札NG（確実なときだけ）
const open = (price, bids) => ({ status: 'open', price, bids });
assert.equal(surelyOver(open(1000, 1), 500), true, '12/9 実画面：税抜1,000円・入札1件、上限500円');
assert.equal(surelyOver(open(8000, 0), 8000), false, '入札なしで今の価格＝上限は入札できる');
assert.equal(surelyOver(open(8000, 2), 8000), true, '入札ありで今の価格＝上限は入札できない');
assert.equal(surelyOver(open(8001, 0), 8000), true);
assert.equal(surelyOver(open(24000, 2), 24410), true, '12/9 実画面 q1255292451：税抜24,000円・入札2件→24,500円から、上限24,410円は入札NG');
assert.equal(nextMinBid(open(24000, 2)), 24500); assert.equal(nextMinBid(open(1000, 1)), 1100);
assert.equal(surelyOver(open(7700, 3), 8000), false, '7,700円＋250円＝7,950円は上限8,000円以内');
assert.equal(surelyOver(open(7800, 3), 8000), true, '7,800円＋250円＝8,050円は上限超え');
assert.equal(bidIncrement(999), 10); assert.equal(bidIncrement(1000), 100); assert.equal(bidIncrement(4999), 100);
assert.equal(bidIncrement(5000), 250); assert.equal(bidIncrement(9999), 250); assert.equal(bidIncrement(10000), 500);
assert.equal(bidIncrement(49999), 500); assert.equal(bidIncrement(50000), 1000);
assert.equal(surelyOver({ status: 'closed', price: 9000, bids: 1 }, 8000), false, '出品中と読めないときは出さない');
assert.equal(surelyOver({ status: 'open', price: 'x', bids: 1 }, 8000), false);
assert.equal(surelyOver(null, 8000), false);
const doc = json => ({ getElementById: () => ({ textContent: json }) });
const nd = JSON.stringify({ props: { pageProps: { initialState: { item: { detail: { item: { auctionId: 'h1', price: 1000, bids: 1, status: 'open' } } } } } } });
assert.equal(pageItem(doc(nd), 'h1').price, 1000);
assert.equal(pageItem(doc(nd), 'h2'), null, '別の出品のデータは使わない');
assert.equal(pageItem(doc('{bad'), 'h1'), null);
assert.ok(code.includes("if (surelyOver(pageItem(document, location.pathname.split('/').pop()), max)) over();"), '開いた時点で確実に上限オーバーなら入札NG');
console.log('yahoo-bid tests passed');

// 12/9 ユーザー指示：上限オーバーのときは「入札」ボタンを出さない（間違えて入札しないように）
assert.ok(!code.includes("again(`入札NG"), '上限オーバーでボタンを出す経路が残っていない');
assert.ok(/if \(min > max\) \{\s*over\(\);/.test(code), '小窓で上限オーバーと分かったときもボタンを出さない');

// 12/10 金額の前に判断した型番
assert.equal(parseModel('#bidmax=7110&cond=x&model=2B-C05CW1'), '2B-C05CW1');
assert.equal(parseModel('#bidmax=7110&model=' + encodeURIComponent('DMR-2X301')), 'DMR-2X301');
assert.equal(parseModel('#bidmax=7110'), '');
assert.equal(parseModel('#bidmax=7110&model=' + encodeURIComponent('<b>x</b>')), '');
assert.equal(parseModel('#bidmax=7110&model=%E0%A4%A'), '');
assert.equal(parseModel('#bidmax=7110&model=' + 'A'.repeat(41)), '');
assert.ok(code.includes("const yen = n => (model ? model + ' ' : '') + n.toLocaleString('ja-JP') + '円';"), '金額の前に型番');

// 2026-12-11 ユーザー指示：入札ボタンの左に「Amazon在庫 N/上限」
{
  const { stockText: st } = context.__YAHOO_BID_TEST__;
  assert.equal(st({ stock: 3, limit: 5 }), 'Amazon在庫 3/5');
  const stockAt = code.indexOf("if (stockInfo) {"), buttonAt = code.indexOf("if (pressButton) {");
  assert.ok(stockAt > 0 && stockAt < buttonAt, '在庫は入札ボタンより前（左）に置く');
  assert.ok(code.includes("stockInfo.stock >= stockInfo.limit ? '#c92a2a'"), '上限に達したら赤');
  assert.ok(code.includes("type: 'bid-stock', model"), '型番で問い合わせる');
}
console.log('yahoo-bid ok');

// 12/11 ユーザー指示：在庫が上限と同じ（以上）なら入札NG、ボタンは出さない
{
  assert.ok(code.includes('stockInfo.stock >= stockInfo.limit; }'), '在庫＝上限も入札NG');
  assert.ok(code.includes("function stockNg() { pressButton = false; say(`入札NG 在庫上限"), '在庫上限ではボタンを出さない');
  assert.ok(code.includes('function again(text, tone) { if (stockFull()) return stockNg();'), 'やり直しの時もボタンを出さない');
  assert.ok(code.includes('if (stockFull()) stockNg();'), '在庫が届いた時点でNGにする');
  assert.ok(code.includes("say(`${LABEL} ${yen(max)}：在庫を確かめています…`"), '在庫が届くまでボタンを出さない');
  assert.ok(code.includes('setTimeout(go, 5000)'), '届かないときは5秒で今までどおり');
  assert.ok(/if \(stockFull\(\)\) return stockNg\(\);\r?\n\s+busy = true/.test(code), '押した時も在庫上限なら止める');
  assert.ok(/return stockNg\(\);[^\n]*\r?\n\s+setPrice\(found\.input, max\)/.test(code), '金額を入れる直前にも在庫上限を確かめる');
  console.log('yahoo-bid stock-ng ok');
}
