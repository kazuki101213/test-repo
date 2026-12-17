// 2026-12-18 ユーザー指示：Amazonの返品が倉庫に戻ったら、確認なしで返送依頼（POST_FLAT_FILE_FBA_CREATE_REMOVAL）まで自動で出す。
// ここは通信しない部分（フィードの文面、処理結果の読み取り、返送する在庫の種類の判断）。

export type RemovalAddress = { name: string; postal: string; prefecture: string; city: string; line: string; phone: string };
export type QuantityKind = 'sellable' | 'unsellable';

const clean = (value: string) => value.replace(/[\t\r\n]+/g, ' ').trim();

// Amazonの書き方（2026-12-18 実際のフィードで確認）：注文の項目は「項目名<TAB>値」を1行ずつ、
// そのあとに MerchantSKU・SellableQuantity・UnsellableQuantity の見出しと、SKUの行。注文IDは最大10文字。
export function removalFeed(orderId: string, address: RemovalAddress, sku: string, kind: QuantityKind): string {
  if (!/^[A-Z0-9]{1,10}$/.test(orderId)) throw new Error('返送注文IDが不正です');
  const fields: [string, string][] = [
    ['MerchantRemovalOrderID', orderId], ['RemovalDisposition', 'Return'],
    ['AddressName', address.name], ['AddressFieldOne', address.line], ['AddressFieldTwo', ''], ['AddressFieldThree', ''],
    ['AddressCity', address.city], ['AddressCountryCode', 'JP'], ['AddressStateOrRegion', address.prefecture],
    ['AddressPostalCode', address.postal], ['ContactPhoneNumber', address.phone], ['ShippingNotes', ''],
  ];
  for (const [name, value] of fields) {
    if (!['AddressFieldTwo', 'AddressFieldThree', 'ShippingNotes'].includes(name) && !clean(value)) throw new Error(name + 'が空です');
  }
  const skuText = clean(sku);
  if (!skuText) throw new Error('SKUが空です');
  return fields.map(([name, value]) => name + '\t' + clean(value)).join('\n')
    + '\nMerchantSKU\tSellableQuantity\tUnsellableQuantity\n'
    + skuText + '\t' + (kind === 'sellable' ? '1\t0' : '0\t1') + '\n';
}

// FBA在庫（details=true）から、返送する在庫の種類を決める。
// SKUは1点ごとに別（通し番号つき）なので、返品された1点だけがある状態でのみ決める（Codex検証の指摘、2026-12-18）。
// 'none'：まだ倉庫で数えられていない。'ambiguous'：2点以上ある・販売可と販売不可の両方がある（別の個体を返送しかねない）。
export function quantityKind(summaries: unknown, sku: string): QuantityKind | 'none' | 'ambiguous' {
  if (!Array.isArray(summaries)) return 'none';
  const rows = summaries.filter(v => v && typeof v === 'object' && (v as Record<string, unknown>).sellerSku === sku) as
    { inventoryDetails?: { fulfillableQuantity?: unknown; unfulfillableQuantity?: { totalUnfulfillableQuantity?: unknown } } }[];
  if (rows.length > 1) return 'ambiguous';
  const number = (value: unknown) => { const n = Number(value ?? 0); return Number.isFinite(n) && n > 0 ? n : 0; };
  const fulfillable = number(rows[0]?.inventoryDetails?.fulfillableQuantity);
  const unfulfillable = number(rows[0]?.inventoryDetails?.unfulfillableQuantity?.totalUnfulfillableQuantity);
  if (fulfillable + unfulfillable === 0) return 'none';
  if (fulfillable + unfulfillable !== 1) return 'ambiguous';
  return fulfillable === 1 ? 'sellable' : 'unsellable';
}

// フィードの処理結果（日本語・英語の両方）を読む。
export function readProcessingReport(text: string): { ok: boolean; processed: number | null; successful: number | null; messages: string[] } {
  const count = (pattern: RegExp) => {
    const match = text.match(pattern);
    return match ? Number(match[1]) : null;
  };
  const processed = count(/(?:処理された件数|records processed)\s*\t+\s*(\d+)/i);
  const successful = count(/(?:成功した件数|records successful)\s*\t+\s*(\d+)/i);
  const messages: string[] = [];
  let errors = 0;
  for (const line of text.split(/\r?\n/)) {
    const cells = line.split('\t');
    if (cells.length < 5 || !/^\d+$/.test(cells[0].trim())) continue;
    const type = cells[3].trim();
    const message = cells.slice(4).join(' ').trim();
    if (/^(エラー|error)$/i.test(type)) errors++;
    if (/^(エラー|error|警告|warning)$/i.test(type) && message) messages.push(message);
  }
  // 1件だけ送るので、処理1件・成功1件・エラー0のときだけ成功（Codex検証の指摘、2026-12-18）。
  return { ok: successful === 1 && (processed === null || processed === 1) && errors === 0, processed, successful, messages };
}
