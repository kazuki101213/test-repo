// 2026-12-07 ユーザー指示：アカウント外注の精算（請求書・領収書 → 委託業務報酬）。
// 売上は長部のもの。アカウント主は Amazon の振込を代わりに受け取り、月の入金合計から利用料を引いた額を長部に振り込む。
import { getSupabase } from '@bussan/shared';

export interface OutsourcedAccount {
  id: string; account_label: string; shop_name: string;
  holder_name: string; holder_postal: string; holder_address: string; monthly_fee: number;
  self_name: string; self_postal: string; self_address: string;
  bank_name: string; bank_branch: string; bank_account_type: string; bank_account_number: string; bank_holder: string;
  active: boolean;
  // 2026-12-07：このアカウントの精算を見られる人（複数選べる）。長部はすべて見られる。
  viewer_staff_ids: string[];
}
export type OutsourcedAccountDraft = Omit<OutsourcedAccount, 'id'> & { id?: string };
export interface SettlementPayout {
  group_id: string; trace_id: string | null; group_start: string | null; group_end: string | null;
  fund_transfer_date: string | null; fund_transfer_status: string | null; total: number; counted: boolean;
}
export interface Settlement {
  account: OutsourcedAccount; month: string; closing_date: string; due_date: string;
  payouts: SettlementPayout[]; total: number; tax: number; fee: number; amount: number;
}

export const emptyAccount = (): OutsourcedAccountDraft => ({
  account_label: '', shop_name: '', holder_name: '', holder_postal: '', holder_address: '', monthly_fee: 5000,
  self_name: '', self_postal: '', self_address: '', bank_name: '', bank_branch: '', bank_account_type: '普通',
  bank_account_number: '', bank_holder: '', active: true, viewer_staff_ids: [],
});

/** 2026-12-07 ユーザー指示：自分の情報（長部）と振込先（長部の口座）はどのアカウントでも同じなので、新しいアカウントには登録済みのものを入れておく。 */
export function newAccountDraft(existing: OutsourcedAccount[]): OutsourcedAccountDraft {
  const draft = emptyAccount();
  const source = existing.find(row => row.self_name.trim() || row.self_address.trim() || row.bank_name.trim());
  if (!source) return draft;
  const keys = ['self_name', 'self_postal', 'self_address', 'bank_name', 'bank_branch', 'bank_account_type', 'bank_account_number', 'bank_holder'] as const;
  for (const key of keys) if (source[key]) draft[key] = source[key];
  return draft;
}

const fail = (error: { message?: string } | null) => { if (error) throw new Error(error.message || '読み込みに失敗しました。'); };

export async function listOutsourcedAccounts(): Promise<OutsourcedAccount[]> {
  const { data, error } = await getSupabase().from('outsourced_amazon_accounts').select('*').order('account_label');
  fail(error);
  return (data ?? []) as OutsourcedAccount[];
}

export async function saveOutsourcedAccount(draft: OutsourcedAccountDraft): Promise<OutsourcedAccount> {
  const { id, ...fields } = draft;
  const row = { ...fields, account_label: fields.account_label.trim(), updated_at: new Date().toISOString() };
  const query = id
    ? getSupabase().from('outsourced_amazon_accounts').update(row).eq('id', id).select('*').single()
    : getSupabase().from('outsourced_amazon_accounts').insert(row).select('*').single();
  const { data, error } = await query;
  fail(error);
  return data as OutsourcedAccount;
}

/** Amazon の振込に出てくるアカウント名（新しいアカウントを登録するときの候補）。 */
export async function payoutAccountLabels(): Promise<string[]> {
  const { data, error } = await getSupabase().from('amazon_payout_groups').select('account_label').limit(1000);
  fail(error);
  return [...new Set((data ?? []).map(row => String((row as { account_label: string }).account_label)))].sort();
}

export async function readSettlement(accountId: string, month: string): Promise<Settlement> {
  const { data, error } = await getSupabase().rpc('read_outsourced_settlement', { p_account: accountId, p_month: month + '-01' });
  fail(error);
  const s = data as Settlement;
  return { ...s, total: Number(s.total), tax: Number(s.tax), fee: Number(s.fee), amount: Number(s.amount),
    payouts: s.payouts.map(p => ({ ...p, total: Number(p.total) })) };
}

export const yenText = (value: number) => '¥' + Math.round(value).toLocaleString('ja-JP');
const jstDate = (value: string | null) => value
  ? new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric' }).format(new Date(value))
  : '';
export const payoutDate = (p: SettlementPayout) => jstDate(p.fund_transfer_date);
export const payoutPeriod = (p: SettlementPayout) => `${jstDate(p.group_start)} – ${jstDate(p.group_end)}`;
export const statusText = (p: SettlementPayout) => !p.counted ? 'カード請求（対象外）'
  : p.fund_transfer_status === 'Succeeded' ? '入金済み' : p.fund_transfer_status === 'Processing' ? '振込中' : '振込済み（状態不明）';
export const monthLabel = (month: string) => `${Number(month.slice(0, 4))}年${Number(month.slice(5, 7))}月`;
export const dayLabel = (date: string) => date ? `${Number(date.slice(0, 4))}年${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日` : '';
/** 月末の日付（作成日の初期値。シートと同じく締め日に作る）。 */
export const monthEnd = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y!, m!, 0)).getUTCDate();
  return `${month}-${String(last).padStart(2, '0')}`;
};
/** 税込金額から、含まれる消費税（10%）と税抜金額（シートと同じ：113,225 → 10,293 と 102,932）。 */
export const taxSplit = (total: number) => { const tax = Math.floor(total * 10 / 110); return { tax, net: total - tax }; };

/** 長部（AA）か。登録・変更・Amazonからの読み込みは長部だけ。 */
export async function isOutsourcedManager(): Promise<boolean> {
  const { data, error } = await getSupabase().rpc('is_outsourced_manager');
  fail(error);
  return data === true;
}
/** 見られる外注アカウントがあるか（サブタブを出すかどうか）。 */
export async function hasVisibleOutsourcedAccount(): Promise<boolean> {
  const { data, error } = await getSupabase().from('outsourced_amazon_accounts').select('id').limit(1);
  if (error) return false;
  return (data ?? []).length > 0;
}
export interface StaffOption { id: string; code: string; name: string; display_name: string | null; is_owner?: boolean | null }
export async function staffOptions(): Promise<StaffOption[]> {
  const { data, error } = await getSupabase().from('staff').select('id,code,name,display_name,is_owner').eq('is_active', true).order('code');
  fail(error);
  return (data ?? []) as StaffOption[];
}
export interface StoreProfile {
  storeName: string | null; businessName: string | null; businessPostal: string | null; businessAddress: string | null;
  contactName: string | null; contactPostal: string | null; contactAddress: string | null;
  status: { participations: number; account: number };
}
/** Amazon に登録しているショップ名・事業者名・住所を読む（保存はしない）。Amazon1・Amazon2 だけ。 */
export async function loadStoreProfile(accountLabel: string): Promise<StoreProfile> {
  const { data, error } = await getSupabase().functions.invoke('amazon-payouts', { body: { action: 'store-profile', accountLabel } });
  if (error) {
    const context = (error as { context?: Response }).context;
    const detail = context ? await context.json().catch(() => null) as { error?: string } | null : null;
    throw new Error(detail?.error || error.message || 'Amazonから読み込めませんでした。');
  }
  return data as StoreProfile;
}
/** 読み込んだ内容を、空欄だけでなく上書きで入れる（ショップ名・アカウント主の名前・住所）。 */
/** 2026-12-07 ユーザー指示：自動で読み込むので、空いている欄だけ入れる（入力済み・保存済みの値は書き換えない）。 */
const blank = (value: string | null | undefined) => !String(value ?? '').trim();
export const storeProfileFields = ['shop_name', 'holder_name', 'holder_postal', 'holder_address'] as const;
export const needsStoreProfile = (draft: OutsourcedAccountDraft) => storeProfileFields.some(key => blank(draft[key]));
export function applyStoreProfile(draft: OutsourcedAccountDraft, p: StoreProfile): OutsourcedAccountDraft {
  const fill = (current: string, value: string | null | undefined) => blank(current) && value ? value : current;
  return {
    ...draft,
    shop_name: fill(draft.shop_name, p.storeName),
    holder_name: fill(draft.holder_name, p.businessName ?? p.contactName),
    holder_postal: fill(draft.holder_postal, p.businessPostal ?? p.contactPostal),
    holder_address: fill(draft.holder_address, p.businessAddress ?? p.contactAddress),
  };
}
