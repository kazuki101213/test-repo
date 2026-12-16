import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const code = await readFile(new URL('./yahoo-address-fill.js', import.meta.url), 'utf8');
new Function(code);
// 2026-12-11：注文画面は読み込み直さずに切り替わる。お届け先の見張りは画面を離れたら止め、注文画面に戻ったら支払い方法へ進む
assert.ok(code.includes("if(!onShipPage()){clearInterval(timer);return;}"), 'お届け先の画面を離れたら見張りをやめる');
assert.ok(code.includes("if(!onShipPage())return;"), '他の画面の「変更する」は止めない');
assert.ok(code.includes('void payAfterShip();'), '住所を入れたら、戻ったときの支払い方法の処理を待つ');
assert.ok(/pending\.store==='ship'\)\{\s*drop\(\);/.test(code), '読み込み直して戻ったときも支払い方法へ');
assert.ok(code.includes('const off=await ensureIdUpdateOff();\n        if(!onShipPage()){clearInterval(timer);return;}') || /const off=await ensureIdUpdateOff\(\);\r?\n\s+if\(!onShipPage\(\)\)/.test(code), '待っている間に画面を離れたら住所を消さない');
// 2026-12-12：画面の切り替え中にチェックが消えても住所を消さない／<html> の印が消えても支払い方法へ進む
assert.ok(code.includes("if(idUpdateImpossible()||!yid||!yid.checked)return;"), 'チェックが無い（切り替え中）ときは見張りが何もしない');
assert.ok(code.includes("if(!off){const now=q('yid');if(!now||now.type!=='checkbox'||!now.checked)return;}"), '今チェックがオンのまま残っているときだけ住所を消す');
assert.ok(code.includes("if(!back||!shipFilled)return;"), '支払い方法へ進むかは画面の中の印ではなく変数で決める');
assert.ok(/finish\(d,'「変更する」'\);\r?\n\s+shipFilled=true;/.test(code), '住所を入れ終えたら印を立てる');
// 2026-12-12：取引ナビの購入手続きでは「クレジットカード払い」が「その他の支払い方法を選択する」の中に隠れている
assert.ok(code.includes("e.textContent.trim()==='その他の支払い方法を選択する'"), '隠れた支払い方法を開いてから探す');
assert.ok(code.includes("hits=(await waitFor(()=>{const h=find();return h.length?h:null;},5000))||[];"), 'カードの選択が出るまで待つ');
// 2026-12-16：開いている取引画面にリンクを貼った（# だけ変わった）ときは、読み込み直して始める
{
  const run = (hash, pathname = '/trade/top') => {
    const on = {}; let reloads = 0;
    const location = { origin: 'https://contact.auctions.yahoo.co.jp', pathname, search: '?aid=d1234567890', hash, reload: () => { reloads += 1; } };
    const store = new Map();
    const sessionStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
    const document = { documentElement: { hasAttribute: () => false, getAttribute: () => '1', setAttribute() {}, removeAttribute() {} }, querySelectorAll: () => [], querySelector: () => null };
    new Function('window', 'location', 'sessionStorage', 'document', 'history', code)({ addEventListener: (n, f) => { on[n] = f; } }, location, sessionStorage, document, { replaceState() {} });
    return { location, fire: h => { location.hash = h; on.hashchange(); return reloads; } };
  };
  const link = '#bussan-fill=12345678-1234-1234-1234-123456789abc';
  assert.equal(run('').fire(link), 1, '同じタブに貼ったら1回読み込み直す');
  assert.equal(run('', '/buyer/payment/input').fire(link), 0, '入力中の画面では読み込み直さない');
  assert.equal(run('').fire('#other'), 0, '関係ない # では読み込み直さない');
  assert.equal(run('').fire('#bussan-fill=------------------------------------'), 0, '壊れたリンクでは読み込み直さない');
}
// 2026-12-16：送料の連絡がある取引（/buyer/edit）でも「その他の住所」に入れる。実際に動かして確かめる
async function runEdit({ formAid = 'h1250846912', result = {}, zip = '4500002' } = {}) {
  const events = [], store = new Map(), banners = {};
  class El {
    constructor(name, value = '') { this.name = name; this._v = value; this.tagName = 'INPUT'; this.checked = false; }
    get value() { return this._v; } set value(v) { this._v = v; }
    dispatchEvent() {} getClientRects() { return radio.checked ? [1] : []; } scrollIntoView() {}
    click() { this.checked = true; events.push('click:' + this.name); }
  }
  const radio = new El('SendInfo1', '2');
  const fields = Object.fromEntries(['shipLastName0', 'shipFirstName0', 'shipZipCode0', 'shipPrefecture0', 'shipCity0', 'shipAddress10', 'shipPhoneNumber0', 'last_name', 'city'].map(n => [n, new El(n, '前の値')]));
  fields.aid = new El('aid', formAid); fields.oid = new El('oid', 'o-1');
  const form = { querySelector: s => s === '#SendAddress2' ? radio : fields[(s.match(/name="?(\w+)"?/) || [])[1]] || null };
  const attrs = new Map();
  const location = { origin: 'https://contact.auctions.yahoo.co.jp', pathname: '/buyer/edit', search: '?aid=h1250846912&oid=o-1', hash: '#bussan-fill=def9f6d0-a574-495f-b2c3-ef1ebe4630d7' };
  const document = {
    documentElement: { hasAttribute: n => attrs.has(n), setAttribute: (n, v) => attrs.set(n, v), getAttribute: n => attrs.get(n), removeAttribute: n => attrs.delete(n) },
    body: { prepend: e => { banners.el = e; }, innerText: '' }, getElementById: () => banners.el || null,
    createElement: () => ({ setAttribute() {}, textContent: '' }), querySelector: s => s === 'form[name=tradeForm]' ? form : null, querySelectorAll: () => [],
  };
  const value = { result: 'ok', last_name: '姓', first_name: '名', zip, prefecture: '愛知県', city: '名古屋市', address: '1-2-3 ビル', phone: '0520000000', ...result };
  const chrome = { runtime: { sendMessage: async m => { events.push(m.type); return { ok: true, value }; } } };
  const sessionStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
  new Function('window', 'location', 'document', 'chrome', 'sessionStorage', 'history', 'HTMLInputElement', 'HTMLSelectElement', 'Node', 'setTimeout', code)(
    { addEventListener() {} }, location, document, chrome, sessionStorage, { replaceState() {} }, El, El, {}, (f) => setImmediate(f));
  await new Promise(r => setTimeout(r, 150));
  return { events, fields, radio, text: banners.el?.textContent || '', left: store.size };
}
{
  const r = await runEdit();
  assert.ok(r.radio.checked, '「その他の住所」を選ぶ');
  assert.deepEqual(['shipLastName0', 'shipFirstName0', 'shipZipCode0', 'shipPrefecture0', 'shipCity0', 'shipAddress10', 'shipPhoneNumber0'].map(n => r.fields[n].value), ['姓', '名', '4500002', '愛知県', '名古屋市', '1-2-3 ビル', '0520000000']);
  assert.equal(r.fields.last_name.value, '前の値', '落札者情報は触らない'); assert.equal(r.fields.city.value, '前の値');
  assert.deepEqual(r.events, ['fm:draftFillAddress', 'click:SendInfo1'], '押すのは「その他の住所」だけ');
  assert.equal(r.left, 0, '1回入れたら覚えを消す');
  const none = await runEdit({ zip: null });
  assert.equal(none.fields.shipZipCode0.value, ''); assert.ok(none.text.includes('郵便番号'), '入っていない欄を知らせる');
  const diff = await runEdit({ formAid: 'x1000000000' });
  assert.deepEqual(diff.events, [], '違う取引なら住所を取りに行かない'); assert.ok(!diff.radio.checked);
  const no = await runEdit({ result: { result: 'no_deliverer' } });
  assert.ok(!no.radio.checked); assert.equal(no.fields.shipCity0.value, '前の値');
}
// 2026-12-16：「登録情報を更新する」の欄が無い取引ナビでは注意を出さない。ストアの画面と、欄がオンのままのときは出す
{
  const expr = code.match(/const idOk=(.+?);\r?\n/)[1];
  const CONTACT = 'https://contact.auctions.yahoo.co.jp', BUY = 'https://buy.auctions.yahoo.co.jp';
  const idOk = (origin, yid, other = false) => new Function('idUpdateImpossible', 'yid', 'location', 'CONTACT', 'return ' + expr)(() => other, yid, { origin }, CONTACT);
  assert.equal(idOk(CONTACT, null), true, '取引ナビ：欄が無ければ注意なし');
  assert.equal(idOk(CONTACT, { checked: true }), false, '取引ナビ：もし欄がオンなら注意');
  assert.equal(idOk(BUY, null), false, 'ストア：欄が見つからなければ注意');
  assert.equal(idOk(BUY, { checked: true }), false, 'ストア：オンのままなら注意');
  assert.equal(idOk(BUY, { checked: false }), true, 'ストア：オフなら注意なし');
  assert.equal(idOk(BUY, null, true), true, 'ストア：その他で欄が消えていれば注意なし');
}
console.log('yahoo-address-fill ok');
