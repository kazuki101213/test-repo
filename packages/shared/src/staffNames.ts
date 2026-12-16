import type { Staff } from './types';
export const STAFF_DISPLAY_NAMES: Record<string, string> = {
  AA: 'AA 長部 一輝', DD: 'DD 久保田 ゆかり', EE: 'EE 石川 秀樹', HH: 'HH 新川 水紀',
  II: 'II 久保田 真由', KK: 'KK 株式会社 コエル', LL: 'LL 土井 花菜', MM: 'MM 株式会社吉光',
};
const labelsByName = new Map([
  ['長部一輝', STAFF_DISPLAY_NAMES.AA], ['久保田ゆかり', STAFF_DISPLAY_NAMES.DD],
  ['石川秀樹', STAFF_DISPLAY_NAMES.EE], ['石川秀櫢', STAFF_DISPLAY_NAMES.EE],
  ['新川水紀', STAFF_DISPLAY_NAMES.HH], ['久保田真由', STAFF_DISPLAY_NAMES.II],
  ['株式会社コエル', STAFF_DISPLAY_NAMES.KK], ['土井花菜', STAFF_DISPLAY_NAMES.LL],
  ['株式会社吉光', STAFF_DISPLAY_NAMES.MM],
]);
export const DELIVERY_STAFF_CODES = ['AA', 'DD', 'EE', 'HH', 'II', 'KK', 'LL', 'MM'] as const;
// 辞めた人。選択肢には出さない（過去の商品・予備・請求書に残る名前はそのまま表示する）。石川秀樹（EE）：2026-12-16 ユーザー指示。
const RETIRED_STAFF_CODES = new Set(['EE']);
export function isRetiredStaff(row: { code?: string }): boolean {
  return RETIRED_STAFF_CODES.has(row.code ?? '');
}
/** 仕入担当者の選択肢。今その人が入っている記録を開いたときだけ、辞めた人も残す（別の人に変わってしまわないように）。 */
export function purchaserChoices<T extends { id: string; code?: string; role?: Staff['role'] }>(rows: T[], currentId?: string | null): T[] {
  return rows.filter(row => row.role !== 'deliverer' && (!isRetiredStaff(row) || row.id === currentId));
}
// 長部一輝（AA）も納品担当者に選べる（2026-11-23 ユーザー指定）。
const EXCLUDED_DELIVERY_ASSIGNEE_CODES = new Set(['KK', 'OO']);
const INVENTORY_PURCHASER_CODES = ['AA', 'OO'] as const;
/** The same purchaser choices in the management and delivery inventory filters. */
export function inventoryPurchaserOptions(rows: readonly (Pick<Staff, 'id' | 'code' | 'name' | 'display_name'> & Partial<Pick<Staff, 'is_active'>>)[]) {
  return INVENTORY_PURCHASER_CODES.flatMap(code => {
    const person = rows.find(row => row.code === code && row.is_active !== false);
    return person ? [{ id: person.id, name: staffDisplayName(person) }] : [];
  });
}
/** Keep assignment choices and the full roster in the same display order. */
export function deliveryStaffOptions<T extends { name: string; code?: string; is_active?: boolean; role?: Staff['role'] }>(
  rows: T[], purpose: 'roster' | 'assignee' = 'roster',
): T[] {
  const codeOf = (row: T) => row.code || DELIVERY_STAFF_CODES.find(code => STAFF_DISPLAY_NAMES[code] === staffDisplayName(row.name));
  const active = rows.filter(row => row.is_active !== false && !RETIRED_STAFF_CODES.has(codeOf(row) ?? ''));
  const roster = DELIVERY_STAFF_CODES.flatMap(code => active.filter(row => codeOf(row) === code));
  const staff = [...roster, ...active.filter(row => row.role === 'admin' && !roster.includes(row))];
  return purpose === 'assignee' ? staff.filter(row => !EXCLUDED_DELIVERY_ASSIGNEE_CODES.has(codeOf(row) ?? '')) : staff;
}
/** Format labels without changing identity fields or saved business names. */
export function staffDisplayName(value: string | Pick<Staff, 'name'> & Partial<Pick<Staff, 'code' | 'display_name'>> | null | undefined): string {
  if (!value) return '';
  if (typeof value !== 'string') return (value.code && STAFF_DISPLAY_NAMES[value.code]) || value.display_name || staffDisplayName(value.name);
  return labelsByName.get(value.replace(/\s/g, '')) || value;
}
export function canViewDeliveryAssignee(staff: Pick<Staff, 'role'>): boolean {
  return staff.role === 'admin';
}
