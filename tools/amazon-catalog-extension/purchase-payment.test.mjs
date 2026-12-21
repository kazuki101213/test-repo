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
console.log('purchase-payment ok');
