import type { Staff } from './types';
export type ApplicationMode = 'delivery' | 'management';
export const applicationModeKey = 'bussan:application-mode';
// 2026-12-17：入札計算ツールは管理者・仕入担当者と、印（can_use_bid_calculator）のある担当者（吉光）。
export function canUseBidCalculator(staff: Pick<Staff, 'role' | 'can_use_bid_calculator'>) { return staff.role === 'admin' || staff.role === 'purchaser' || staff.can_use_bid_calculator === true; }
// 3アプリ化 第3段階（2026-12-17）：「長部（AA）だけ」をやめ、担当者の表の持ち主の印（is_owner）で決める。
// 印の列がまだ無いDBでは、今までどおり AA を持ち主として扱う。
export function isAppOwner(staff: Pick<Staff, 'code'> & { is_owner?: boolean | null }) { return staff.is_owner == null ? staff.code === 'AA' : staff.is_owner === true; }
export function canOpenManagement(staff: Pick<Staff, 'role'>) { return staff.role === 'admin' || staff.role === 'purchaser'; }
export function canOpenManagementPage(staff: Pick<Staff, 'role'>, page: string) {
  return staff.role === 'admin' || (staff.role === 'purchaser' && ['inventory', 'spares'].includes(page));
}
export function initialApplication(search: string, hash: string, stored: string | null): ApplicationMode {
  const params = new URLSearchParams(search);
  if (params.get('setup') === '1' || hash.includes('type=invite') || hash.includes('type=recovery')) return 'delivery';
  if (params.has('taskKind') || hash.startsWith('#admin-')) return 'management';
  if (params.has('itemId') || (params.has('invoiceId') && params.has('invoiceMonth')) || hash === '#bid-calculator' || hash === '#bid-work-days') return 'delivery';
  return stored === 'management' ? 'management' : 'delivery';
}
export function opensManagementByDefault(staff: Pick<Staff, 'code' | 'role' | 'is_owner'>, search: string, hash: string, stored: string | null) {
  return isAppOwner(staff) && staff.role === 'admin' && stored !== 'delivery' && stored !== 'management'
    && initialApplication(search, hash, 'management') === 'management';
}
export function resetApplicationChoiceForLogin() {
  try {
    // A manual switch applies to the current login, not the next sign-in.
    if (window.sessionStorage.getItem(applicationModeKey) === 'delivery') window.sessionStorage.removeItem(applicationModeKey);
  } catch { /* The default route also works without a saved application choice. */ }
}
export function switchApplication(mode: ApplicationMode, deliveryUrl = 'https://test-repo-delivery.vercel.app/') {
  if (document.documentElement.dataset.appHost === 'unified') {
    window.sessionStorage.setItem(applicationModeKey, mode);
    const url = new URL(window.location.href);
    for (const key of ['taskKind', 'itemId', 'taskId', 'invoiceStaffId', 'billingMonth', 'invoiceId', 'invoiceMonth']) url.searchParams.delete(key);
    if (url.hash === '#bid-calculator' || url.hash === '#bid-work-days' || url.hash.startsWith('#admin-')) url.hash = '';
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    window.location.reload();
  } else window.location.assign(deliveryUrl);
}
