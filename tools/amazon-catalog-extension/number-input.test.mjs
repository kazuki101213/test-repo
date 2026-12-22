// 2026-12-22 数字の欄：全角→半角、金額はカンマ。node number-input.test.mjs
import assert from 'node:assert/strict';
import { halfWidthNumber, numberText, moneyText, enhanceNumberInput, formValues } from './number-input.js';

assert.equal(halfWidthNumber('１２，３４５．６'), '12,345.6');
assert.equal(numberText('１２，３４５'), '12345');
assert.equal(numberText('12,345円'), '12345');
assert.equal(numberText(' ２０ '), '20');
assert.equal(numberText('１２．５', true), '12.5');
assert.equal(numberText('1.2.3', true), '1.23');
assert.equal(numberText(null), '');
assert.equal(moneyText('1234567'), '1,234,567');
assert.equal(moneyText('999'), '999');
assert.equal(moneyText(''), '');

// 画面の欄のまね（HTMLInputElement の value を持つ小さな作り）。
class FakeInput {
  constructor() { this._v = ''; this.dataset = {}; this.listeners = {}; this.selectionStart = null; this.attrs = {}; }
  removeAttribute(n) { delete this.attrs[n]; }
  hasAttribute(n) { return n in this.attrs; }
  addEventListener(t, f) { (this.listeners[t] ??= []).push(f); }
  fire(t, e = {}) { for (const f of this.listeners[t] ?? []) f(e); }
  setSelectionRange(a) { this.selectionStart = a; }
}
globalThis.HTMLInputElement = { prototype: {} };
Object.defineProperty(HTMLInputElement.prototype, 'value', {
  get() { return this._v; }, set(v) { this._v = String(v); }, configurable: true,
});
Object.setPrototypeOf(FakeInput.prototype, HTMLInputElement.prototype);

const money = enhanceNumberInput(new FakeInput(), 'money');
assert.equal(money.type, 'text');
assert.equal(money.inputMode, 'numeric');
assert.equal(money.maxLength, 11);
money.value = 12000;
assert.equal(money._v, '12,000');      // 表示はカンマ付き
assert.equal(money.value, '12000');     // 読むと数字だけ
assert.equal(Number(money.value), 12000);
money.value = '';
assert.equal(money._v, '');
// 全角で打つ：変換中は触らず、確定で半角＋カンマ
money._v = '１２３４５'; money.selectionStart = 5;
money.fire('input', { isComposing: true });
assert.equal(money._v, '１２３４５');
assert.equal(money.value, '12345');     // 変換中でも読むと半角
money.fire('compositionend');
assert.equal(money._v, '12,345');
assert.equal(money.selectionStart, 6);
// 半角で打つ：その場でカンマ
money._v = '1234'; money.selectionStart = 4;
money.fire('input', { isComposing: false });
assert.equal(money._v, '1,234');
// 途中に打ってもカーソルは打った所の後ろ
money._v = '1,2834'; money.selectionStart = 4; // 「1,28」の後ろ
money.fire('input', {});
assert.equal(money._v, '12,834');
assert.equal(money.selectionStart, 4);       // 「12,8」の後ろ

const rate = enhanceNumberInput(new FakeInput(), 'integer');
rate._v = '２３'; rate.fire('compositionend');
assert.equal(rate._v, '23');
rate.value = 1234; assert.equal(rate._v, '1234'); // カンマを付けない

const weight = enhanceNumberInput(new FakeInput(), 'decimal');
assert.equal(weight.inputMode, 'decimal');
weight._v = '２３．５ｇ'; weight.fire('blur');
assert.equal(weight._v, '23.5');

// FormData の値（カンマ入り）を数字だけにする
globalThis.FormData = class { constructor(f) { this.e = f.entries; } [Symbol.iterator]() { return this.e[Symbol.iterator](); } };
const priceInput = enhanceNumberInput(new FakeInput(), 'money'); priceInput.name = 'list_price'; priceInput.value = 45800;
const fakeForm = { entries: [['list_price', '45,800'], ['model_no', 'ABC-1']], querySelectorAll: () => [priceInput] };
assert.deepEqual(formValues(fakeForm), { list_price: '45800', model_no: 'ABC-1' });
console.log('number-input: ALL PASS');
