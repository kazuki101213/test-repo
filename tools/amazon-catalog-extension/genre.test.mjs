import assert from 'node:assert/strict';
import test from 'node:test';
import { genreForCategory, PRODUCT_GENRES, estimateProductAmounts } from '../../apps/admin/src/productEstimates.ts';

// 2026-12-07 Amazonのカテゴリ（一番上）からジャンルを決める。
test('genre follows the top Amazon category', () => {
  assert.equal(genreForCategory('ドラッグストア'), 'ドラッグストア');
  assert.equal(genreForCategory('家電＆カメラ'), '家電＆カメラ');
  assert.equal(genreForCategory('ホーム＆キッチン'), 'ホーム&キッチン');
  assert.equal(genreForCategory('車＆バイク'), '車&バイク');
  assert.equal(genreForCategory('スポーツ＆アウトドア'), 'スポーツ&アウトドア');
  assert.equal(genreForCategory('ベビー＆マタニティ'), 'ベビー用品・マタニティ');
  assert.equal(genreForCategory(' パソコン・周辺機器 '), 'パソコン・周辺機器');
  assert.equal(genreForCategory('PCソフト'), '');
  assert.equal(genreForCategory(''), '');
  assert.equal(genreForCategory(null), '');
});
test('drugstore is a selectable genre with the beauty payout rate', () => {
  assert.ok(PRODUCT_GENRES.includes('ドラッグストア'));
  assert.deepEqual(estimateProductAmounts('ドラッグストア', 22490), estimateProductAmounts('ビューティー', 22490));
});
