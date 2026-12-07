import { assertEquals } from 'https://cdn.jsdelivr.net/gh/denoland/deno_std@0.224.0/assert/mod.ts';
import { approvalLink, listingEligibility, payoutCorrection, targetCostFor, usedMarket, insightCategory, accessoriesOf, accessoryPhrases } from './index.ts';

Deno.test('rule target: payout minus the profit rate of the selling price (brackets by payout)', () => {
  assertEquals([targetCostFor(12000, 10000, null), targetCostFor(50000, 42775, null), targetCostFor(70000, 60000, null)], [7240, 32775, 48100]);
  assertEquals(targetCostFor(25000, 20000, 15), 16250);
  // 2026-12-04 振込5万円超：低回転は20%、中・高・未設定は17%。5万円以下は回転に関係なし。
  assertEquals([targetCostFor(70000, 60000, null, '低'), targetCostFor(70000, 60000, null, '中'), targetCostFor(70000, 60000, null, '高'), targetCostFor(50000, 42775, null, '低')], [46000, 48100, 48100, 32775]);
  assertEquals(targetCostFor(70000, 60000, 15, '低'), 49500);
  // No.96 の例：26,980円・振込23,539円・20% → 23,539 − 5,396
  assertEquals(targetCostFor(26980, 23539, null), 18143);
});

Deno.test('same payout needs no change', () => {
  assertEquals(payoutCorrection({ list_price: 50000, payout_estimate: 40027, target_cost: 30027, target_profit_rate: null }, 40027), null);
});

Deno.test('a rule target is recalculated from the new payout', () => {
  assertEquals(payoutCorrection({ list_price: 50000, payout_estimate: 42775, target_cost: 32775, target_profit_rate: null }, 40027),
    { payout_estimate: 40027, target_cost: 30027, manual_target_kept: false });
});

Deno.test('a one-yen rounding difference still counts as the rule', () => {
  assertEquals(payoutCorrection({ list_price: 50000, payout_estimate: 39111, target_cost: 29112, target_profit_rate: null }, 41859)?.target_cost, 31859);
});

Deno.test('an entered profit rate is used', () => {
  assertEquals(payoutCorrection({ list_price: 25000, payout_estimate: 20000, target_cost: 16250, target_profit_rate: 15 }, 21000)?.target_cost, 17250);
});

Deno.test('a hand-entered target is kept', () => {
  assertEquals(payoutCorrection({ list_price: 40000, payout_estimate: 30000, target_cost: 20000, target_profit_rate: null }, 31000),
    { payout_estimate: 31000, target_cost: 20000, manual_target_kept: true });
});

Deno.test('eligibility: no restriction is 出品○', () => {
  assertEquals(listingEligibility([]), { ok: true, reason: null });
});
Deno.test('eligibility: short reasons for each restriction', () => {
  assertEquals(listingEligibility([{ reasons: [{ reasonCode: 'APPROVAL_REQUIRED', message: 'このブランドの出品には承認が必要です' }] }]).reason, 'ブランド申請');
  assertEquals(listingEligibility([{ reasons: [{ reasonCode: 'APPROVAL_REQUIRED', message: 'このカテゴリーの出品には承認が必要です' }] }]).reason, 'カテゴリー申請');
  assertEquals(listingEligibility([{ reasons: [{ reasonCode: 'APPROVAL_REQUIRED', message: '承認が必要です' }] }]).reason, '申請が必要');
  assertEquals(listingEligibility([{ reasons: [{ reasonCode: 'NOT_ELIGIBLE', message: '中古品は出品できません' }] }]).reason, '中古不可');
  assertEquals(listingEligibility([{ reasons: [{ reasonCode: 'NOT_ELIGIBLE', message: '出品できません' }] }]).reason, '出品不可');
  assertEquals(listingEligibility([{ reasons: [{ reasonCode: 'ASIN_NOT_FOUND' }] }]), { ok: false, reason: 'ASINなし' });
});
Deno.test('market: lowest of used very good FBA offers including shipping (same as price patrol)', () => {
  const offer = (sub: string, fba: boolean, price: number, ship = 0) => ({ SubCondition: sub, IsFulfilledByAmazon: fba, ListingPrice: { Amount: price }, Shipping: { Amount: ship } });
  assertEquals(usedMarket([offer('very_good', true, 20000), offer('very_good', true, 22000, 0), offer('very_good', true, 21000), offer('good', true, 15000), offer('very_good', false, 9000)]), { price: 20000, count: 3 });
  assertEquals(usedMarket([offer('very_good', true, 20000), offer('very_good', true, 21001)]), { price: 20000, count: 2 });
  assertEquals(usedMarket([offer('good', true, 15000)]), { price: null, count: 0 });
});
Deno.test('approval link: only seller central https links are used', () => {
  assertEquals(approvalLink([{ reasons: [{ reasonCode: 'APPROVAL_REQUIRED', links: [{ resource: 'https://example.com/x' }, { resource: 'https://sellercentral.amazon.co.jp/hz/approvalrequest?asin=B000000001' }] }] }]), 'https://sellercentral.amazon.co.jp/hz/approvalrequest?asin=B000000001');
  assertEquals(approvalLink([{ reasons: [{ reasonCode: 'APPROVAL_REQUIRED' }] }]), null);
});

Deno.test('category: root of the catalog classification (2026-12-07 genre from the API)', () => {
  const item = { classifications: [{ marketplaceId: 'A1VC38T7YXB528', classifications: [{ displayName: 'ソニック', classificationId: '3', parent: { displayName: 'オーラルケア', classificationId: '2', parent: { displayName: 'ドラッグストア', classificationId: '1' } } }] }] };
  assertEquals(insightCategory(item), { id: '3', name: 'ソニック', path: 'ドラッグストア > オーラルケア > ソニック', root: 'ドラッグストア' });
  const leafOnly = { summaries: [{ marketplaceId: 'A1VC38T7YXB528', browseClassification: { displayName: 'ソニック', classificationId: '3' } }] };
  assertEquals(insightCategory(leafOnly), { id: '3', name: 'ソニック', path: 'ソニック', root: null });
  assertEquals(insightCategory({}), null);
  assertEquals(insightCategory(null), null);
});

Deno.test('accessories: only the accessories, without headings (2026-12-07 memo for OO)', () => {
  const jp = 'A1VC38T7YXB528';
  const item = { attributes: {
    included_components: [{ value: 'ヘッドホン', marketplace_id: jp }, { value: '付属品:ケーブル（1.2m、2.5m 各1）、保証書', marketplace_id: jp }, { value: 'other', marketplace_id: 'X' }],
    bullet_point: [{ value: '高音質で付属品も充実', marketplace_id: jp }, { value: '【付属品】イヤーピース 各サイズ2個', marketplace_id: jp }],
    product_description: [{ value: '本体です。<br>付属品：取扱説明書 1冊、保証書 1部【仕様】重さ', marketplace_id: jp }],
  } };
  assertEquals(accessoriesOf(item), 'ヘッドホン、ケーブル（1.2m、2.5m 各1）、保証書\nイヤーピース 各サイズ2個\n取扱説明書 1冊、保証書 1部');
  assertEquals(accessoriesOf({ attributes: { bullet_point: [{ value: '高音質で付属品も充実', marketplace_id: jp }] } }), null);
  assertEquals(accessoriesOf(null), null);
  assertEquals(accessoriesOf({ attributes: { included_components: [{ value: '付属のケーブル', marketplace_id: jp }] } }), '付属のケーブル');
  assertEquals(accessoriesOf({ attributes: { included_components: [{ value: 'イヤホン付属', marketplace_id: jp }] } }), 'イヤホン');
});

Deno.test('accessories: keep what Amazon registered, and pick 〇〇付属 / 〇〇同梱 phrases (plan A+)', () => {
  const jp = 'A1VC38T7YXB528';
  const item = {
    summaries: [{ marketplaceId: jp, itemName: 'SONY◆MDR-NC31E ノイズキャンセリング イヤホン Xperiaシリーズのみ対応【純正品】ブラック' }],
    attributes: { included_components: [{ value: 'ヘッドバンド', marketplace_id: jp }] },
  };
  assertEquals(accessoriesOf(item), 'ヘッドバンド');
  const wi = { attributes: {
    included_components: [{ value: '付属:USB Type-C(TM)ケーブル(約20cm)、キャリングケース', marketplace_id: jp }],
    bullet_point: [
      { value: 'シリコン製の柔らかいネックバンドを採用 たたんで収納できるハードケース付属', marketplace_id: jp },
      { value: 'ノイズキャンセリング機能付き。付属のケーブルで充電できます', marketplace_id: jp },
      { value: '最大52時間連続再生 イヤホン付属', marketplace_id: jp },
    ],
  } };
  assertEquals(accessoriesOf(wi), 'USB Type-C(TM)ケーブル(約20cm)、キャリングケース\nハードケース\nイヤホン');
  assertEquals(accessoryPhrases('ACアダプター、イヤーピース同梱。付属品は箱に入っています'), ['イヤーピース']);
  assertEquals(accessoryPhrases('ACアダプターが付属しています'), ['ACアダプター']);
  assertEquals(accessoryPhrases('高音質で付属物も充実'), []);
  assertEquals(accessoryPhrases('標準付属バッテリーで長時間'), []);
  // 見出しの判定（「付属：」「【付属】」の形だけ）でも拾わない。
  assertEquals(accessoriesOf({ attributes: { bullet_point: [{ value: '標準付属バッテリーで長時間', marketplace_id: jp }, { value: '高音質 付属バッテリー 2個', marketplace_id: jp }] } }), null);
  assertEquals(accessoryPhrases('Bluetooth対応。USB Type-Cケーブル付属'), ['USB Type-Cケーブル']);
  assertEquals(accessoryPhrases('ACアダプターを同梱しています'), ['ACアダプター']);
});
