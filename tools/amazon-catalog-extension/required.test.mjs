import assert from 'node:assert/strict';
import test from 'node:test';
import { batteryInput, missingCatalogFields, sizeTier } from './shipping.js';

test('電池の値は、直したときだけ数と合計グラムで送る', () => {
  assert.equal(batteryInput(null), null);
  assert.equal(batteryInput({ count: '', weightGrams: '' }), null);
  assert.deepEqual(batteryInput({ count: '3', weightGrams: '12.5' }), { p_count: 3, p_weight_g: 12.5 });
  for (const bad of [{ count: '3', weightGrams: '' }, { count: '0', weightGrams: '1' }, { count: '1.5', weightGrams: '1' }, { count: '1', weightGrams: '0' }]) assert.throws(() => batteryInput(bad), /電池の数/);
});
test('registration needs model, maker, genre, turnover and a sale price', () => {
  assert.deepEqual(missingCatalogFields({ model_no: 'BTL1100', maker: 'Panasonic', genre: 'DIY・工具・ガーデン', shipping_category: '小', turnover: '低', list_price: '15800' }), []);
  assert.deepEqual(missingCatalogFields({ model_no: 'BTL1100', maker: 'Panasonic', genre: 'DIY・工具・ガーデン', shipping_category: '小', turnover: '', list_price: '15800' }), ['回転']);
  assert.deepEqual(missingCatalogFields({ model_no: ' ', maker: '', genre: '', turnover: '', list_price: '0' }), ['型番', 'メーカー', 'ジャンル', 'サイズ区分', '回転', '販売想定金額']);
  assert.deepEqual(missingCatalogFields({ model_no: 'A', maker: 'B', genre: 'C', shipping_category: 'ブ', turnover: '中', list_price: 'abc' }), ['販売想定金額']);
});

test('Amazonのサイズ区分はDBと同じ境目', () => {
  const tier = (sidesMm, weightG) => sizeTier({ sidesMm, weightG });
  assert.equal(tier([20, 250, 180], 250), '小型');
  assert.equal(tier([250, 180, 20], 251), '標準');
  assert.equal(tier([450, 350, 200], 9000), '標準');
  assert.equal(tier([451, 350, 200], 9000), '大型');
  assert.equal(tier([1000, 500, 500], 1000), '特大型');
  assert.equal(sizeTier(null), '');
});
