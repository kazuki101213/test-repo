import { productModelText } from '@bussan/shared';
import type { InventoryItem } from './api';
import { productSerial } from './inventory';

export const inventorySearchFields = [
  { value: 'serial', label: '通番号' },
  { value: 'sku', label: 'SKU' },
  { value: 'model', label: '型番' },
  { value: 'accessory_name', label: '付属品名' },
  { value: 'asin', label: 'ASIN' },
  { value: 'marketplace_item_id', label: '商品ID' },
  { value: 'tracking_no', label: '追跡番号' },
] as const;
export type InventorySearchField = typeof inventorySearchFields[number]['value'];

function normalizeSerialSearch(value: string): string {
  return value.normalize('NFKC').trim().toLocaleLowerCase();
}

/**
 * 数字だけの通番号は、同じ本体から派生した a/aa/aaa・b・c などの
 * 文字サフィックスをまとめて検索する。サフィックスを入力した場合は
 * これまでどおり、その通番号だけを完全一致で検索する。
 */
export function matchesSerialFamily(candidate: string, query: string): boolean {
  const normalizedCandidate = normalizeSerialSearch(candidate);
  const normalizedQuery = normalizeSerialSearch(query);
  if (!normalizedQuery) return true;
  if (!/^\d+$/.test(normalizedQuery)) return normalizedCandidate === normalizedQuery;
  return new RegExp(`^${normalizedQuery}[a-z]*$`, 'i').test(normalizedCandidate);
}

// 2026-12-24：通番号の検索は、画面に出している通番号（同梱の付属品は本体の番号）で行う（inventoryFilters と同じ式）。
const shownInventorySerial = (i: InventoryItem) => { const own = productSerial(i.sku, i.lot_seq); return i.is_accessory && !/^\d+c+$/i.test(own) && i.inventory_parent_serial ? i.inventory_parent_serial.toLowerCase() : own; };

export function matchesInventorySearch(item: InventoryItem, field: InventorySearchField, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  const value = field === 'serial' ? shownInventorySerial(item)
    : field === 'model' ? (item.is_accessory ? item.title : productModelText(item))
    : field === 'accessory_name' ? (item.is_accessory ? item.title : '')
    : item[field];
  const candidate = String(value ?? '').toLocaleLowerCase();
  return field === 'serial' ? matchesSerialFamily(candidate, query) : candidate.includes(needle);
}
