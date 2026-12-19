import { batteryNeeded, categoryOf, packageOf } from './index.ts';
import { batteryFromParts, estimateBattery } from '../_shared/amazonBattery.ts';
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
Deno.test('電池の推定は、カタログの値を優先し、おかしい値は使わない', async () => {
  const item = { summaries: [{ marketplaceId: 'A1VC38T7YXB528', itemName: 'ECM-W3S' }], attributes: { item_weight: [{ value: 127, unit: 'grams' }], battery: [{ cell_composition: [{ value: 'lithium_ion' }], weight: [{ value: 0, unit: 'grams' }] }] } };
  const parts = [{ part: '送信機', count: 1, weightGramsEach: 2 }, { part: '受信機', count: 1, weightGramsEach: 3 }, { part: 'ケース', count: 1, weightGramsEach: 10.04 }];
  assertEquals(batteryFromParts(parts, item), { count: 3, weightGrams: 15 });
  assertEquals(batteryFromParts([{ part: 'x', count: 1, weightGramsEach: 100 }], item), null); // 商品の重さに対して重すぎる
  assertEquals(batteryFromParts([{ part: 'x', count: 0, weightGramsEach: 1 }], item), null);
  assertEquals(batteryFromParts([], item), null);
  assertEquals(batteryFromParts(parts, { attributes: { num_batteries: [{ quantity: 2 }] } }), { count: 2, weightGrams: 15 });
  Deno.env.set('GEMINI_API_KEY', 'test');
  const reply = (body: unknown, status = 200) => (() => Promise.resolve(new Response(JSON.stringify(body), { status }))) as unknown as typeof fetch;
  const ok = { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ batteries: parts }) }] } }] };
  assertEquals(await estimateBattery(item, { get: reply(ok), pauseMs: 0 }), { count: 3, weightGrams: 15 });
  assertEquals(await estimateBattery(item, { get: reply({}, 429), pauseMs: 0 }), null);
  assertEquals(await estimateBattery(item, { get: reply({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'x' }] } }] }), pauseMs: 0 }), null);
  // 混雑・おかしな答えのあとでも、3回目で決まる。商品名は属性からも読む
  let calls = 0, sent = '';
  const flaky = ((_: string, init: RequestInit) => { calls++; sent = String(init.body); return Promise.resolve(calls === 1 ? new Response('{}', { status: 429 }) : new Response(JSON.stringify(calls === 2 ? { candidates: [{ finishReason: 'MAX_TOKENS' }] } : ok))); }) as unknown as typeof fetch;
  assertEquals(await estimateBattery({ attributes: { ...item.attributes, item_name: [{ value: '属性の商品名' }] } }, { get: flaky, pauseMs: 0 }), { count: 3, weightGrams: 15 });
  assertEquals([calls, sent.includes('属性の商品名')], [3, true]);
  assertEquals(await estimateBattery(item, { get: flaky, budgetMs: 1000 }), null);
  Deno.env.delete('GEMINI_API_KEY');
  assertEquals(await estimateBattery(item, { get: reply(ok), pauseMs: 0 }), null);
});
