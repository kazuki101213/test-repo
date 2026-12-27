import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const code = await readFile(new URL('./purchase-payment.js', import.meta.url), 'utf8');
new Function(code)();
const { parsePurchasePayment: parse, pageTarget } = globalThis.bussanPurchasePayment;
// メルカリの購入手続き（2026-12-21 実画面の文字）
assert.deepEqual(parse('mercari', ['購入の確認', '支払い方法', '変更する', 'クレジットカード決済', '***********1012 06/31', 'カード名義の登録について', 'メルペイ(クレジット)なら今すぐ使えて支払いはまとめて1月31日まででOK！', '配送先', '変更する']),
  { method: 'card', last4: '1012', label: 'クレジットカード 下4桁1012' });
assert.deepEqual(parse('mercari', ['支払い方法', '変更する', 'メルペイ残高', '配送先']), { method: 'balance', last4: null, label: 'メルペイ残高' });
assert.equal(parse('mercari', ['支払い方法', '変更する', '選択してください', '配送先']), null);
assert.equal(parse('mercari', ['配送先']), null);
// Yahoo!フリマの購入手続き（ラジオの選択）
const flea = [{ name: 'method', checked: false, label: 'PayPay残高' }, { name: 'method', checked: false, label: 'PayPayクレジット' },
  { name: 'method', checked: true, label: 'クレジットカード 一括払い' }, { name: 'creditcard', checked: true, label: '**** **** **** 7630 03/30' },
  { name: 'creditcard', checked: false, label: '**** **** **** 8109 10/30' }];
assert.deepEqual(parse('flea', [], flea), { method: 'card', last4: '7630', label: 'クレジットカード 下4桁7630' });
// PayPay残高を選んだら、隠れて選ばれたままのカードは使わない
const fleaBalance = flea.map(r => r.name === 'method' ? { ...r, checked: r.label === 'PayPay残高' } : r);
assert.deepEqual(parse('flea', [], fleaBalance), { method: 'balance', last4: null, label: 'PayPay残高' });
// クレジットカードを選んだのにカードが分からなければ送らない
assert.equal(parse('flea', [], flea.map(r => r.name === 'creditcard' ? { ...r, checked: false } : r)), null);
// ヤフオク（ストア）の注文確認
assert.deepEqual(parse('store', ['お支払い方法', 'クレジットカード', 'AMEX ****1004', '変更', 'お届け先']), { method: 'card', last4: '1004', label: 'クレジットカード 下4桁1004' });
// 有効期限や金額の数字を下4桁と間違えない
assert.equal(globalThis.bussanPurchasePayment.cardLast4('18,500円 03/30'), null);
// 画面の見分け
const t = u => pageTarget(new URL(u));
assert.deepEqual(t('https://jp.mercari.com/purchase/m47792791424'), { site: 'mercari', marketplace: 'メルカリ', itemId: 'm47792791424' });
assert.deepEqual(t('https://paypayfleamarket-sec.yahoo.co.jp/item/z753208514/order'), { site: 'flea', marketplace: 'ヤフフリ', itemId: 'z753208514' });
assert.deepEqual(t('https://buy.auctions.yahoo.co.jp/order/review?auctionId=q1254896262'), { site: 'store', marketplace: 'ヤフオク', itemId: 'q1254896262' });
assert.deepEqual(t('https://contact.auctions.yahoo.co.jp/buyer/payment/input?aid=m1253460705'), { site: 'contact', marketplace: 'ヤフオク', itemId: 'm1253460705' });
assert.equal(t('https://jp.mercari.com/item/m47792791424'), null);
assert.equal(t('https://jp.mercari.com/transaction/m47792791424'), null);
// カード以外の名前に数字が混ざっても送らない・カードなのに下4桁が無ければ送らない（Codex指摘）
assert.deepEqual(parse('mercari', ['支払い方法', 'コンビニ払い 1234567890123456', '配送先']), { method: 'other', last4: null, label: 'コンビニ払い' });
assert.equal(parse('mercari', ['支払い方法', 'クレジットカード決済', '配送先']), null);
// 2026-12-27 クーポンの選択肢を支払い方法と取り違えない（実際に「【PayPay決済限定】ゴールドクーポン…」が控えられた）
const coupon = { name: 'coupon', checked: true, label: '【PayPay決済限定】ゴールドクーポン 5,000円以上の落札・購入で使える500円OFF' };
assert.deepEqual(parse('contact', [], [coupon, { name: 'pay', checked: true, label: 'PayPayクレジット' }]), { method: 'other', last4: null, label: 'PayPayクレジット' });
assert.equal(parse('contact', [], [coupon]), null);
assert.deepEqual(parse('store', ['お支払い方法', 'PayPay決済限定 500円OFFクーポン', 'クレジットカード', 'AMEX ****1004', 'お届け先']), { method: 'card', last4: '1004', label: 'クレジットカード 下4桁1004' });
// 2026-12-27 買ったあとの画面（実画面の文字）：ヤフオクのストアの取引ナビ、Yahoo!ショッピングの注文詳細
const { parsePaidMethod: paid, parsePaidFields: paidFields, shoppingOrderId, bundleMembers } = globalThis.bussanPurchasePayment;
const paypayCredit = { method: 'other', last4: null, label: 'PayPayクレジット' };
assert.deepEqual(paid('PayPayクレジット VISA  **** **** **** 7630'), paypayCredit);
assert.deepEqual(paid('PayPayクレジット Visa 下4桁7630 注文履歴とPayPayアプリの表示が異なる場合'), paypayCredit);
assert.deepEqual(paid('クレジットカード AMEX **** **** **** 1004'), { method: 'card', last4: '1004', label: 'クレジットカード 下4桁1004' });
assert.deepEqual(paid('PayPay残高'), { method: 'balance', last4: null, label: 'PayPay残高' });
// 1つに決まらないもの・知らない支払い方法は控えない
for (const text of ['', 'PayPay残高 PayPayクレジット', 'PayPay残高 VISA **** 7630', 'VISA **** 7630 AMEX **** 1004', 'クレジットカード', 'コンビニ払い', '注文履歴とPayPayアプリの表示が異なる場合']) assert.equal(paid(text), null, text);
assert.deepEqual(paidFields([['注文番号', 'ssol-shopping-11004639'], ['お支払い方法', 'PayPayクレジット Visa 下4桁7630'], ['支払い金額(税込)', '9,460円']]), paypayCredit);
assert.equal(paidFields([['お届け先', 'PayPayクレジット']]), null);
assert.equal(shoppingOrderId([['注文番号', ' SSOL-shopping-11004639 ']]), 'ssol-shopping-11004639');
assert.equal(shoppingOrderId([['注文番号', '11004639']]), null);
assert.deepEqual(t('https://buy.auctions.yahoo.co.jp/order/status?auctionId=g1257415243'), { site: 'paid-store', marketplace: 'ヤフオク', itemId: 'g1257415243' });
assert.deepEqual(t('https://odhistory.shopping.yahoo.co.jp/order-history/details'), { site: 'paid-shopping', marketplace: 'Yahoo！ショッピング', itemId: null });
assert.equal(t('https://odhistory.shopping.yahoo.co.jp/order-history/list'), null);
// まとめて取引：一覧に代表の商品が入っているときだけ、同じ組の商品を返す
const bundle = ids => ({ props: { pageProps: { initialState: { bundle: { bundle: { items: ids.map(auctionId => ({ auctionId })) } } } } } });
assert.deepEqual(bundleMembers(bundle(['1256736018', '1256739201']), '1256736018'), ['1256739201']);
assert.deepEqual(bundleMembers(bundle(['r1255321526', 'p1255309397']), 'r1255321526'), ['p1255309397']);
assert.deepEqual(bundleMembers(bundle(['1256739201']), '1256736018'), []);
assert.deepEqual(bundleMembers(bundle(['1256736018', 'こわれたID']), '1256736018'), []);
assert.deepEqual(bundleMembers(null, '1256736018'), []);
console.log('purchase-payment ok');
