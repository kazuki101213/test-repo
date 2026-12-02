import assert from 'node:assert/strict';
import test from 'node:test';
import { missingCatalogFields } from './shipping.js';
test('registration needs model, maker, genre, turnover and a sale price', () => {
  assert.deepEqual(missingCatalogFields({ model_no: 'BTL1100', maker: 'Panasonic', genre: 'DIY・工具・ガーデン', turnover: '低', list_price: '15800' }), []);
  assert.deepEqual(missingCatalogFields({ model_no: 'BTL1100', maker: 'Panasonic', genre: 'DIY・工具・ガーデン', turnover: '', list_price: '15800' }), ['回転']);
  assert.deepEqual(missingCatalogFields({ model_no: ' ', maker: '', genre: '', turnover: '', list_price: '0' }), ['型番', 'メーカー', 'ジャンル', '回転', '販売想定金額']);
  assert.deepEqual(missingCatalogFields({ model_no: 'A', maker: 'B', genre: 'C', turnover: '中', list_price: 'abc' }), ['販売想定金額']);
});
