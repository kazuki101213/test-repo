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
console.log('yahoo-address-fill ok');
