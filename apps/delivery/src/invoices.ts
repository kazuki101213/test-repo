import type { InvoiceReceipt } from '@bussan/shared';
import { getSupabase } from '@bussan/shared';

export interface InvoiceDetails {
  issuer_name: string; postal: string; address: string; phone: string; email: string;
  recipient: string; bank: string; bank_code: string; branch: string; branch_code: string;
  account_type: string; account_number: string; holder: string; holder_kana: string; source_month: string;
}
export interface InvoiceProfile { staff_id: string; details: InvoiceDetails; unit_price: number; enabled: boolean; staff?: { code: string; roster_order: number | null; is_active: boolean } | null }
export interface InvoiceLine {
  date: string | null; description: string; quantity: number; unit_price: number; amount?: number;
  lot_seq?: number; serial?: string; item_id?: string; title?: string; packed_on?: string;
}
export interface InvoiceSnapshot {
  review_edited?: boolean;
  profile: InvoiceDetails; lines: InvoiceLine[]; extras?: InvoiceLine[];
  receipt_lines?: InvoiceReceipt[]; receipt_subtotal?: number; subtotal: number; tax_percent: number; tax?: number;
}
export interface Invoice {
  id: string; staff_id: string; billing_month: string; issued_on: string; extras: InvoiceLine[];
  note: string; snapshot: InvoiceSnapshot; total: number; version: number; updated_at: string;
  approved_at?: string;
}
export interface MonthlyGrossProfitRow { sku: string; sold_on: string; purchaser_name: string | null; gross_profit: number }
export interface MonthlyGrossProfit { rows: MonthlyGrossProfitRow[]; total: number }

export async function invoiceProfiles(): Promise<InvoiceProfile[]> {
  const { data, error } = await getSupabase().from('delivery_invoice_profiles').select('staff_id,details,unit_price,enabled,staff(code,roster_order,is_active)').order('staff_id');
  if (error) throw error;
  return data as unknown as InvoiceProfile[];
}
export async function findInvoice(staff: string, month: string): Promise<Invoice | null> {
  const { data, error } = await getSupabase().from('delivery_invoices').select('*').eq('staff_id', staff).eq('billing_month', month + '-01').maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const { data: approval, error: approvalError } = await getSupabase().from('delivery_invoice_approvals').select('approved_at').eq('invoice_id', data.id).maybeSingle();
  if (approvalError) throw approvalError;
  return { ...data, approved_at: approval?.approved_at } as Invoice;
}
export async function prepareInvoice(staff: string, month: string): Promise<InvoiceSnapshot> {
  const { data, error } = await getSupabase().rpc('prepare_delivery_invoice', { p_staff: staff, p_month: month + '-01' });
  if (error) throw error;
  return data as InvoiceSnapshot;
}
export async function monthlyGrossProfit(purchaserId: string | null, month: string): Promise<MonthlyGrossProfit> {
  const { data, error } = await getSupabase().rpc('monthly_gross_profit_by_purchaser', { p_purchaser_id: purchaserId, p_month: month + '-01' });
  if (error) throw error;
  return data as MonthlyGrossProfit;
}
// 2026-12-30：入札作業日の予定（planned）と、実際に作業した日（worked。まだなければ null）。任せる前の月・担当でない人・この仕組みのないDBでは null。
export interface BidInvoiceDays { planned: string[]; worked: string[] | null; recorded_through: string | null }
export async function bidInvoiceDays(staff: string, month: string): Promise<BidInvoiceDays | null> {
  const { data, error } = await getSupabase().rpc('bid_invoice_days', { p_staff: staff, p_month: month });
  if (error) { if (error.code === 'PGRST202') return null; throw error; }
  return data as BidInvoiceDays | null;
}
// 請求書を初めて開いたときにチェックを入れておく日：実際の日が決まっていればその日、まだの日は予定。まだ来ていない日は入れない。
export const startingBidDays = (bid: BidInvoiceDays, today = japanToday()): string[] => {
  const recorded = (day: string) => !!bid.worked && !!bid.recorded_through && day <= bid.recorded_through;
  return [...new Set([...(bid.worked ?? []), ...bid.planned.filter(day => day <= today && !recorded(day))])].sort();
};
export async function saveInvoice(staff: string, month: string, issued: string, extras: InvoiceLine[], note: string, previous: Invoice | null): Promise<Invoice> {
  const fields = { issued_on: issued, extras, note };
  const query = previous
    ? getSupabase().from('delivery_invoices').update(fields).eq('id', previous.id).eq('version', previous.version)
    : getSupabase().from('delivery_invoices').insert({ ...fields, staff_id: staff, billing_month: month + '-01' });
  const { data, error } = await query.select('*').maybeSingle();
  if (error) {
    if (error.code === '23505') throw new Error('この月の請求書はすでに保存されています。月を選び直して開いてください。');
    throw error;
  }
  if (!data) throw new Error('別の画面で更新されています。月を選び直して最新の請求書を開いてください。');
  return data as Invoice;
}
export async function saveInvoiceProfile(profile: InvoiceProfile): Promise<void> {
  const { data, error } = await getSupabase().from('delivery_invoice_profiles')
    .update({ details: profile.details, unit_price: profile.unit_price }).eq('staff_id', profile.staff_id).select('staff_id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('設定を保存する権限がありません。');
}
export const yen = (amount: number) => '¥' + amount.toLocaleString('ja-JP');
export async function submitDocuments(staff: string, month: string, issued: string, extras: InvoiceLine[], note: string, previous: Invoice | null, invoice: boolean, receipts: boolean, onSubmitted?: (result: { invoice: Invoice | null; receipt_version: number | null }) => void): Promise<Invoice | null> {
  const { data, error } = await getSupabase().rpc('submit_invoice_documents', { p_staff: staff, p_month: month + '-01', p_invoice: invoice, p_receipts: receipts, p_issued: issued || null, p_extras: extras, p_note: note, p_version: previous?.version ?? null });
  if (error) throw error;
  onSubmitted?.({ invoice: data.invoice as Invoice | null, receipt_version: data.receipt_version ?? null });
  return data.invoice as Invoice | null;
}
export const japanToday = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
export function recentInvoiceMonths(today = japanToday()): string[] {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  return Array.from({ length: 6 }, (_, offset) =>
    new Date(Date.UTC(year, month - 1 - offset, 1)).toISOString().slice(0, 7));
}
