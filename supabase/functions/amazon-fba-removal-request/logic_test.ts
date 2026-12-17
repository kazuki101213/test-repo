import { assert } from 'jsr:@std/assert@1';
import { quantityKind, readProcessingReport, removalFeed } from './logic.ts';

const address = { name: '久保田真由', postal: '795-0000', prefecture: '愛媛県', city: '大洲市', line: '1-2-3', phone: '09000000000' };

Deno.test('フィードは項目を1行ずつ、そのあとにSKUの表', () => {
  const text = removalFeed('R12AB34CD5', address, '2499a-AAII-20261218-193', 'unsellable');
  const lines = text.trim().split('\n');
  assert(lines[0] === 'MerchantRemovalOrderID\tR12AB34CD5');
  assert(lines[1] === 'RemovalDisposition\tReturn');
  assert(lines.includes('AddressCountryCode\tJP'));
  assert(lines.includes('AddressStateOrRegion\t愛媛県'));
  assert(lines.at(-2) === 'MerchantSKU\tSellableQuantity\tUnsellableQuantity');
  assert(lines.at(-1) === '2499a-AAII-20261218-193\t0\t1');
  assert(lines.every(line => line.split('\t').length <= 3));
});

Deno.test('販売可なら SellableQuantity に1', () => {
  assert(removalFeed('R1', address, 'SKU1', 'sellable').trim().endsWith('SKU1\t1\t0'));
});

Deno.test('注文IDが10文字を超える・住所が空ならフィードを作らない', () => {
  let failed = 0;
  try { removalFeed('R1234567890', address, 'SKU1', 'sellable'); } catch { failed++; }
  try { removalFeed('R1', { ...address, line: ' ' }, 'SKU1', 'sellable'); } catch { failed++; }
  try { removalFeed('R1', address, '', 'sellable'); } catch { failed++; }
  assert(failed === 3);
});

Deno.test('タブや改行が入った値は空白にする', () => {
  const text = removalFeed('R1', { ...address, line: '1-2\t3\n4' }, 'SKU1', 'sellable');
  assert(text.includes('AddressFieldOne\t1-2 3 4\n'));
});

Deno.test('在庫：返品の1点だけがあるときに種類を決める', () => {
  const row = (f: number, u: number, sku = 'S') => ({ sellerSku: sku, inventoryDetails: { fulfillableQuantity: f, unfulfillableQuantity: { totalUnfulfillableQuantity: u } } });
  assert(quantityKind([row(1, 0)], 'S') === 'sellable');
  assert(quantityKind([row(0, 1)], 'S') === 'unsellable');
  assert(quantityKind([row(0, 0)], 'S') === 'none');
  assert(quantityKind([row(1, 0, 'OTHER')], 'S') === 'none');
  assert(quantityKind(null, 'S') === 'none');
  // 別の個体を返送しかねないときは決めない
  assert(quantityKind([row(1, 1)], 'S') === 'ambiguous');
  assert(quantityKind([row(2, 0)], 'S') === 'ambiguous');
  assert(quantityKind([row(1, 0), row(0, 1)], 'S') === 'ambiguous');
});

Deno.test('処理結果：実際の失敗例（存在しないSKU）は失敗', () => {
  const report = 'フィード処理結果：\n\t処理された件数\t\t0\n\t成功した件数\t\t0\n\n処理されたファイルの行番号\tSKU\tエラーコード\tエラータイプ\tエラーメッセージ\n'
    + '100001\t-\t3\t情報\tエラーによりこのフィードを処理できませんでした。\n100002\t-\t2\t警告\t有効な商品が見つかりません。\n14\t-\t2\t警告\tSKU が無効です。\n';
  const result = readProcessingReport(report);
  assert(!result.ok && result.processed === 0 && result.successful === 0);
  assert(result.messages.includes('SKU が無効です。'));
});

Deno.test('処理結果：成功1件・エラー無しなら成功', () => {
  const result = readProcessingReport('フィード処理結果：\n\t処理された件数\t\t1\n\t成功した件数\t\t1\n');
  assert(result.ok && result.successful === 1);
  assert(readProcessingReport('Feed Processing Summary:\n\tNumber of records processed\t\t1\n\tNumber of records successful\t\t1\n').ok);
});

Deno.test('処理結果：成功が1でもエラーの行があれば失敗', () => {
  const result = readProcessingReport('\t成功した件数\t\t1\n1\t-\t1\tエラー\tRemovalDisposition が必要です。\n');
  assert(!result.ok && result.messages[0] === 'RemovalDisposition が必要です。');
});

Deno.test('処理結果：件数が1件でなければ失敗', () => {
  assert(!readProcessingReport('\t処理された件数\t\t2\n\t成功した件数\t\t2\n').ok);
  assert(!readProcessingReport('\t処理された件数\t\t2\n\t成功した件数\t\t1\n').ok);
});
