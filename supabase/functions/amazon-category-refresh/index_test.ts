import { batteryNeeded, categoryOf, packageOf } from './index.ts';
function assertEquals(a: unknown, b: unknown) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} !== ${JSON.stringify(b)}`); }
Deno.test('カタログの一番細かいカテゴリと道筋を読む', () => {
  const item = { classifications: [{ marketplaceId: 'A1VC38T7YXB528', classifications: [{ displayName: 'ブルーレイレコーダー', classificationId: '2134', parent: { displayName: 'テレビ・レコーダー', classificationId: '20', parent: { displayName: '家電＆カメラ', classificationId: '1' } } }] }] };
  assertEquals(categoryOf(item), { id: '2134', name: 'ブルーレイレコーダー', path: '家電＆カメラ > テレビ・レコーダー > ブルーレイレコーダー' });
});
Deno.test('classifications が無ければ summaries のカテゴリ、どちらも無ければ null', () => {
  assertEquals(categoryOf({ summaries: [{ marketplaceId: 'A1VC38T7YXB528', browseClassification: { displayName: 'ヘッドホン', classificationId: '99' } }] }), { id: '99', name: 'ヘッドホン', path: 'ヘッドホン' });
  assertEquals(categoryOf({ summaries: [{ marketplaceId: 'OTHER', browseClassification: { displayName: 'x', classificationId: '1' } }] }), null);
});
Deno.test('梱包の3辺と重さを mm・g に直す（インチ・ポンドも）', () => {
  const m = 'A1VC38T7YXB528';
  assertEquals(packageOf({ dimensions: [{ marketplaceId: m, package: { length: { value: 10, unit: 'inches' }, width: { value: 20, unit: 'centimeters' }, height: { value: 3, unit: 'centimeters' }, weight: { value: 1, unit: 'pounds' } } }] }),
    { lengthMm: 254, widthMm: 200, heightMm: 30, weightG: 454 });
  assertEquals(packageOf({ dimensions: [{ marketplaceId: m, package: { length: { value: 10, unit: 'centimeters' }, width: { value: 20, unit: 'centimeters' }, weight: { value: 300, unit: 'grams' } } }] }), null);
  assertEquals(packageOf({ dimensions: [{ marketplaceId: 'OTHER', package: {} }] }), null);
  assertEquals(packageOf({}), null);
});
Deno.test('電池の入力が要るのは、電池が必須のリチウム電池で数か重量が無い商品だけ', () => {
  const m = 'A1VC38T7YXB528';
  const item = (cell: string, required: boolean, quantity: number | null, weight: number | null) => ({ attributes: {
    batteries_required: [{ value: required, marketplace_id: m }], ...(quantity === null ? {} : { num_batteries: [{ quantity, marketplace_id: m }] }),
    battery: [{ cell_composition: [{ value: cell }], ...(weight === null ? {} : { weight: [{ unit: 'grams', value: weight }] }), marketplace_id: m }] } });
  assertEquals(batteryNeeded(item('lithium_ion', true, null, 0)), true);   // 2625 ECM-W3S（断られた）
  assertEquals(batteryNeeded(item('lithium_ion', true, 1, null)), true);
  assertEquals(batteryNeeded(item('lithium_ion', true, 1, 0.8)), false);   // 出品できている
  assertEquals(batteryNeeded(item('manganese', true, null, null)), false); // 出品できている
  assertEquals(batteryNeeded(item('lithium_ion', false, null, null)), false);
  assertEquals(batteryNeeded({ attributes: {} }), false);
  assertEquals(batteryNeeded({}), null);
});
