import { STATUSES } from './constants';
import { PURCHASE_SOURCES, SELECTABLE_MARKETPLACES, SALES_DESTINATIONS, accountLabelFor } from './marketplaceAccounts';
import { isFbaChannel, isSelfShippingChannel, salesChannelLabel, siteDisplayName, YAHOO_FLEA_LABEL } from './salesChannels';
// 2026-12-02 ユーザー指定：フィルターの表示順は 販売状態→販売先→仕入先（その後に仕入担当者→納品担当者）
// 2026-12-03 ユーザー指示（管理・納品アプリ共通）：
// - 販売状態は STATUSES の順（Amazon返品依頼は販売済の下、Amazon補填申請中はその下）。
// - 販売先は FBA1 の上に「FBA」、自己発送1 の上に「自己発送」（アカウントを問わずまとめて絞り込む。メルカリ・ヤフオクと同じ形）。
// - Yahoo!フリマ・ヤフフリ・PayPayフリマは「Yahoo!フリマ」に統一。販売先・仕入先の「その他」はなくす。
// 末尾が 1・2 のアカウントの前に、数字を除いた名前（FBA・自己発送・メルカリ・ヤフオク）を置く。
const salesFilterValues = [...new Set(SALES_DESTINATIONS.flatMap(label => /[12]$/.test(label) ? [label.replace(/[12]$/, ''), label] : [label]))];
const purchaseFilterValues = [...new Set(SELECTABLE_MARKETPLACES.flatMap(value => [siteDisplayName(value), ...PURCHASE_SOURCES.filter(label => accountLabelFor(value, label))]))];
export const INVENTORY_FILTER_GROUPS = [
  { field: 'status', label: '販売状態', values: STATUSES },
  { field: 'sales_channel', label: '販売先', values: salesFilterValues },
  { field: 'marketplace', label: '仕入先', values: purchaseFilterValues },
] as const;
export type InventoryFilters = Partial<Record<typeof INVENTORY_FILTER_GROUPS[number]['field'], string[]>>;

function salesFamily(value: string | null | undefined): string {
  return isFbaChannel(value) ? 'FBA' : isSelfShippingChannel(value) ? '自己発送' : siteDisplayName(value);
}

export function matchesInventoryFilters(item: {
  marketplace?: string | null;
  sales_channel?: string | null;
  status?: string | null;
  purchase_account_label?: string | null;
  sales_account_label?: string | null;
}, filters: InventoryFilters): boolean {
  const matches = {
    marketplace: [siteDisplayName(item.marketplace), accountLabelFor(item.marketplace, item.purchase_account_label)],
    sales_channel: [salesFamily(item.sales_channel), salesChannelLabel(item.sales_channel), accountLabelFor(item.sales_channel, item.sales_account_label)],
    status: [item.status],
  };
  return INVENTORY_FILTER_GROUPS.every(({ field }) =>
    !filters[field]?.length || filters[field]!.some(value => matches[field].includes(value)));
}

/**
 * データベースの絞り込み（app.inventory_account_filter_matches）に渡す形に直す。
 * 画面の「FBA」「自己発送」「Yahoo!フリマ」は、データベースの値（FBA・FBA1・FBA2 など）に広げて渡す。
 */
export function inventoryFiltersForQuery(filters: InventoryFilters): InventoryFilters {
  const expand = (value: string): string[] =>
    value === 'FBA' ? ['FBA', 'FBA1', 'FBA2']
      : value === '自己発送' ? ['自己発送', '自己発送1', '自己発送2']
      : value === YAHOO_FLEA_LABEL ? ['ヤフフリ', 'PayPayフリマ']
      : [value];
  const result: InventoryFilters = { ...filters };
  for (const field of ['sales_channel', 'marketplace'] as const) {
    if (filters[field]?.length) result[field] = [...new Set(filters[field]!.flatMap(expand))];
  }
  return result;
}
