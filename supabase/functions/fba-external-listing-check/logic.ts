// 2026-12-17 ユーザー指示：FBAは写真承認後「商品登録お願いします。」、商品登録が済んだら「FBA納品お願いします。」。
// アプリから登録していない（セラーセントラルで直接出品した）商品は、10分おきにAmazonでSKUの出品を確かめる。
// FBAは倉庫に着くまで購入可能（BUYABLE）にならないので、購入可能かは見ない。出品（SKU）が日本・同じASIN・Amazon配送で、
// エラーが無ければ「商品登録済み」。読むだけで、Amazonの出品も在庫も変えない。
export const marketplace = 'A1VC38T7YXB528';
type Obj = Record<string, any>;
export type CheckItem = { id: string; sku: string | null; asin: string | null; sales_channel: string | null; status: string };

export function accountForFba(channel: string | null): 'amazon-1' | 'amazon-2' | null {
  if (channel === 'FBA2') return 'amazon-2';
  if (channel === 'FBA' || channel === 'FBA1') return 'amazon-1';
  return null;
}

export function externalFbaListingFound(listing: Obj | null, item: CheckItem): boolean {
  if (!listing || !item.sku || listing.sku !== item.sku) return false;
  const summary = (Array.isArray(listing.summaries) ? listing.summaries : []).find((s: Obj) => s?.marketplaceId === marketplace);
  if (!summary || (item.asin && summary.asin !== item.asin)) return false;
  const fba = (listing.attributes?.fulfillment_availability ?? []).some((v: Obj) => v?.fulfillment_channel_code === 'AMAZON_JP')
    || (Array.isArray(listing.fulfillmentAvailability) && listing.fulfillmentAvailability.some((v: Obj) => v?.fulfillmentChannelCode === 'AMAZON_JP'));
  const errors = (Array.isArray(listing.issues) ? listing.issues : []).filter((v: Obj) => v?.severity === 'ERROR');
  return fba && errors.length === 0;
}
