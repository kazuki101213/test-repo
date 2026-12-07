// 2026-12-07 ユーザー指示：アカウント外注の精算（請求書・領収書 → 委託業務報酬）。
// 売上は長部のもの。アカウント主は Amazon の振込を代わりに受け取り、月の入金合計から利用料を引いた額を長部に振り込む。
import { getSupabase } from '@bussan/shared';

export interface OutsourcedAccount {
  id: string; account_label: string; shop_name: string;
  holder_name: string; holder_postal: string; holder_address: string; monthly_fee: number;
  self_name: string; self_postal: string; self_address: string;
  bank_name: string; bank_branch: string; bank_account_type: string; bank_account_number: string; bank_holder: string;
  active: boolean;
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
  bank_account_number: '', bank_holder: '', active: true,
});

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
