export const japanMarketplace = 'A1VC38T7YXB528';

export type SaleOrderItem = {
  order_id: string;
  line_id: string;
  sku: string;
  asin: string;
  product_title: string;
  fulfillment: 'AMAZON' | 'MERCHANT';
  purchased_at: string;
  amount: number | null;
};

/** 1個の注文の単価（円の整数）。分からなければ null。 */
export function unitPriceYen(item: any): number | null {
  const unit = item?.product?.price?.unitPrice;
  if (unit?.currencyCode !== 'JPY' || typeof unit.amount !== 'string' || !/^\d{1,9}(\.0+)?$/.test(unit.amount)) return null;
  if (item.quantityOrdered !== undefined && item.quantityOrdered !== 1) return null;
  const yen = Number(unit.amount);
  return yen > 0 ? yen : null;
}

export type CancelledOrderLine = { order_id: string; line_id: string; sku: string };

// 売れた注文（FBAは支払い待ちの PENDING を含む、2026-11-29 ユーザー指示）と、キャンセルされた注文の行を分けて返す。
// 予約注文（PENDING_AVAILABILITY）と出荷不能（UNFULFILLABLE）は売れたものとして扱わない。
export function orderSaleLines(order: any): { sales: SaleOrderItem[]; cancelled: CancelledOrderLine[] } {
  const none = { sales: [], cancelled: [] };
  const fulfillment = order?.fulfillment?.fulfilledBy;
  const status = order?.fulfillment?.fulfillmentStatus;
  if (order?.salesChannel?.marketplaceId !== japanMarketplace ||
      (fulfillment !== 'AMAZON' && fulfillment !== 'MERCHANT') ||
      typeof order.orderId !== 'string' || !/^\d{3}-\d{7}-\d{7}$/.test(order.orderId) ||
      !Array.isArray(order.orderItems)) return none;
  const orderCancelled = status === 'CANCELLED';
  // 支払い待ち（PENDING）はFBAだけ売れたものとして扱う。自己発送は支払い確定まで発送できないため、従来どおり確定を待つ。
  const sold = (['UNSHIPPED', 'PARTIALLY_SHIPPED', 'SHIPPED'].includes(status) || (status === 'PENDING' && fulfillment === 'AMAZON')) &&
    typeof order.createdTime === 'string' && Number.isFinite(Date.parse(order.createdTime));
  if (!orderCancelled && !sold) return none;
  const result: { sales: SaleOrderItem[]; cancelled: CancelledOrderLine[] } = { sales: [], cancelled: [] };
  for (const item of order.orderItems) {
    const sku = item?.product?.sellerSku, asin = item?.product?.asin, lineId = item?.orderItemId;
    if (typeof sku !== 'string' || !sku.trim() || sku.length > 160 ||
        typeof lineId !== 'string' || !lineId || lineId.length > 80) continue;
    if (orderCancelled || item.fulfillment?.fulfillmentStatus === 'CANCELLED') {
      result.cancelled.push({ order_id: order.orderId, line_id: lineId, sku });
      continue;
    }
    if (typeof asin !== 'string' || !/^[A-Z0-9]{10}$/.test(asin)) continue;
    result.sales.push({ order_id: order.orderId, line_id: lineId, sku, asin, fulfillment,
      purchased_at: new Date(order.createdTime).toISOString(), amount: unitPriceYen(item),
      product_title: typeof item.product.title === 'string' ? item.product.title.slice(0, 100) : '' });
  }
  return result;
}

export function confirmedOrderItems(order: any): SaleOrderItem[] {
  return orderSaleLines(order).sales;
}
