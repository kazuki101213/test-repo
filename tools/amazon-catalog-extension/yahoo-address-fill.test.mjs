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
console.log('yahoo-address-fill ok');
