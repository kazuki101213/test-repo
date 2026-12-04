import { cachedReceiptBlob } from './receiptBlobCache';
import { getSupabase } from './supabase';

export type InvoiceDocumentType = 'invoice' | 'receipt' | 'receipt_photo';
export const reimbursementCategories = [
  '配送費', '旅費交通費', '梱包資材費', '消耗品費', '支払手数料', '外注費', '研修費', '保管料', '固定費', '変動費',
] as const;
export type ReimbursementCategory = typeof reimbursementCategories[number];
export interface ReceiptDetails { spent_on: string | null; description: string; amount: number | null; category: ReimbursementCategory; include_in_invoice: boolean }
export interface InvoiceReceipt extends Partial<Omit<ReceiptDetails, 'category'>> {
  category?: ReimbursementCategory | null;
  payee?: string;
  memo?: string;
  version?: number;
  id: string;
  original_name: string;
  storage_path: string;
  document_type: InvoiceDocumentType;
  mime_type: string;
  url: string;
}
const bucket = 'invoice-receipts';
const receiptFields = 'id,original_name,storage_path,document_type,mime_type,spent_on,description,amount,category,payee,memo,include_in_invoice,version';
export type InvoiceReceiptSummary = Omit<InvoiceReceipt, 'url'> & { billing_month: string };

export function releaseReceiptImages(rows: InvoiceReceipt[]) {
  rows.forEach(row => URL.revokeObjectURL(row.url));
}

export async function loadInvoiceReceipts(staffId: string, month: string): Promise<InvoiceReceipt[]> {
  const sb = getSupabase();
  const { data, error } = await sb.from('invoice_receipts').select(receiptFields)
    .eq('staff_id', staffId).eq('billing_month', month + '-01').order('created_at').order('id');
  if (error) throw error;
  return loadReceiptImages(data ?? []);
}

export async function loadInvoiceReceiptHistory(staffId: string, firstMonth: string, lastMonth: string): Promise<InvoiceReceiptSummary[]> {
  const sb = getSupabase();
  const rows: InvoiceReceiptSummary[] = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await sb.from('invoice_receipts').select(`billing_month,${receiptFields}`)
      .eq('staff_id', staffId).gte('billing_month', firstMonth + '-01').lte('billing_month', lastMonth + '-01')
      .order('billing_month', { ascending: false }).order('spent_on', { ascending: false, nullsFirst: false })
      .order('id').range(offset, offset + pageSize - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < pageSize) return rows;
  }
}

export async function createInvoiceReceiptLink(storagePath: string): Promise<string> {
  const { data, error } = await getSupabase().storage.from(bucket).createSignedUrl(storagePath, 300);
  if (error) throw error;
  return data.signedUrl;
}

export async function loadReceiptImages(files: Omit<InvoiceReceipt, 'url'>[]): Promise<InvoiceReceipt[]> {
  const sb = getSupabase();
  const {data:session,error:sessionError}=await sb.auth.getSession();
  if(sessionError)throw sessionError;
  const user=session.session?.user.id;
  if(!user)throw new Error('ログインしてください。');
  const rows: InvoiceReceipt[] = [];
  try {
    for (const record of files) {
      const blob = await cachedReceiptBlob(user,record.storage_path,async()=>{
        const { data, error } = await sb.storage.from(bucket).download(record.storage_path);
        if(error)throw error;
        return data;
      });
      rows.push({
        ...record,
        document_type: record.document_type ?? 'receipt_photo',
        mime_type: record.mime_type ?? (blob.type || (record.storage_path.endsWith('.pdf') ? 'application/pdf' : 'image/jpeg')),
        url: URL.createObjectURL(blob),
      } as InvoiceReceipt);
    }
    return rows;
  } catch (e) { releaseReceiptImages(rows); throw e; }
}

async function receiptJpeg(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/')) throw new Error('領収書は画像（JPEG・PNGなど）を選択してください。');
  if (file.size > 20 * 1024 * 1024) throw new Error('画像は1枚20MB以内で選択してください。');
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    try { await image.decode(); } catch { throw new Error('この画像形式を開けません。JPEGまたはPNGで保存して選び直してください。'); }
    const scale = Math.min(1, 2600 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('画像を読み込めませんでした。');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('画像を変換できませんでした。')), 'image/jpeg', .94));
  } finally { URL.revokeObjectURL(url); }
}

export async function uploadInvoiceReceipt(staffId: string, month: string, file: File, documentType: InvoiceDocumentType = 'receipt_photo', details?: ReceiptDetails): Promise<void> {
  if (file.size > 20 * 1024 * 1024) throw new Error('ファイルは1件20MB以内で選択してください。');
  const isPdf = file.type === 'application/pdf' || file.name.toLocaleLowerCase().endsWith('.pdf');
  if (!isPdf && !file.type.startsWith('image/')) throw new Error('画像またはPDFファイルを選択してください。');
  if (isPdf) {
    try { const { PDFDocument } = await import('pdf-lib'); const pdf = await PDFDocument.load(await file.arrayBuffer()); if (!pdf.getPageCount()) throw new Error('empty'); }
    catch { throw new Error('このPDFを開けません。パスワードのないPDFで保存して選び直してください。'); }
  }
  const blob = isPdf ? file : await receiptJpeg(file);
  const extension = isPdf ? 'pdf' : 'jpg';
  const mimeType = isPdf ? 'application/pdf' : 'image/jpeg';
  const path = `${staffId}/${month}/${crypto.randomUUID()}.${extension}`;
  const sb = getSupabase();
  const { error } = await sb.storage.from(bucket).upload(path, blob, { contentType: mimeType, upsert: false, cacheControl: '0' });
  if (error) throw error;
  const { error: insertError } = await sb.from('invoice_receipts').insert({ staff_id: staffId, billing_month: month + '-01', storage_path: path, original_name: file.name.slice(0, 255) || (isPdf ? 'document.pdf' : 'receipt.jpg'), document_type: documentType, mime_type: mimeType, ...(details ?? {}) });
  if (insertError) {
    // 保存を断られた（同じ領収書が別の月にある等）ときは、先に上げた写真を残さない
    await sb.storage.from(bucket).remove([path]).catch(() => undefined);
    throw insertError;
  }
}

export async function removeInvoiceReceipt(id: string): Promise<void> {
  const { data, error } = await getSupabase().from('invoice_receipts').delete().eq('id', id).select('id');
  if (error) throw error;
  if (!data?.length) throw new Error('領収書を削除できません。承認済みの場合は変更できません。');
}

export function invoiceReceiptDetails(rows: InvoiceReceipt[]): InvoiceReceipt[] {
  return rows.filter(row => row.document_type !== 'invoice' && row.include_in_invoice && row.spent_on && row.description?.trim() && row.amount != null);
}
export async function updateInvoiceReceipt(row: InvoiceReceipt, details: ReceiptDetails): Promise<void> {
  const { data, error } = await getSupabase().from('invoice_receipts').update(details).eq('id', row.id).eq('version', row.version ?? 1).select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('この明細は更新されています。再読み込みしてください。');
}
