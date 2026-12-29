// 3アプリ化（2026-12-17）：アプリごとに許可する配信元を環境変数で足せる。未設定なら今までの値だけ。
const envList = (name: string): string[] => {
  let raw = '';
  try { raw = (globalThis as { Deno?: { env: { get(key: string): string | undefined } } }).Deno?.env.get(name) ?? ''; }
  catch { raw = ''; } // 環境変数を読む許可がない所（テストなど）は、設定なしとして扱う。
  return raw.split(',').map(value => value.trim()).filter(Boolean);
};
export const deliveryOrigin = envList('DELIVERY_APP_ORIGIN')[0] ?? 'https://test-repo-delivery.vercel.app';
export const deliveryOrigins = new Set([deliveryOrigin, 'https://bussan-delivery.vercel.app', ...envList('ALLOWED_ORIGINS')]);
export function friendUrl(value: string | undefined): string | null {
  try {
    const url = new URL(value || '');
    return url.protocol === 'https:' && ['line.me', 'lin.ee'].includes(url.hostname) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
export async function hashCode(code: string): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code))), n => n.toString(16).padStart(2, '0')).join('');
}
// 2026-12-28：ヤフオク入札の連絡。決まった文「入札開始」「入札終了」だけを受け付ける（前後の空白・全角半角の違いは許す）。
export function bidReportKind(text: unknown): 'start' | 'end' | null {
  if (typeof text !== 'string' || text.length > 40) return null;
  const value = text.normalize('NFKC').replace(/\s/g, '');
  return value === '入札開始' ? 'start' : value === '入札終了' ? 'end' : null;
}
export function bidReportReply(kind: 'start' | 'end', at: Date) {
  const time = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(at);
  return `${kind === 'start' ? '入札開始' : '入札終了'}を記録しました（${time}）。`;
}
export function linkCode(text: unknown): string | null {
  return typeof text === 'string' ? /^連携\s+([a-f0-9]{32})$/.exec(text.trim())?.[1] ?? null : null;
}
// 2026-12-29：公式LINEが入ったグループの出来事。文字とファイル名だけを本文にし、写真などは種類だけ残す。
export interface GroupEvent { p_group: string; p_kind: 'join' | 'leave' | 'message' | 'unsend'; p_at: string; p_user: string | null; p_message: string | null; p_type: string | null; p_body: string | null }
export function groupEvent(event: any): GroupEvent | null {
  const source = event?.source;
  if (source?.type !== 'group' || !/^C[0-9a-f]{32}$/.test(source.groupId || '') || !Number.isFinite(event.timestamp)) return null;
  const base = { p_group: source.groupId, p_at: new Date(event.timestamp).toISOString(), p_user: /^U[0-9a-f]{32}$/.test(source.userId || '') ? source.userId : null, p_message: null, p_type: null, p_body: null };
  if (event.type === 'join' || event.type === 'leave') return { ...base, p_kind: event.type };
  const id = event.type === 'unsend' ? event.unsend?.messageId : event.type === 'message' ? event.message?.id : null;
  if (typeof id !== 'string' || !/^\d{1,64}$/.test(id)) return null;
  if (event.type === 'unsend') return { ...base, p_kind: 'unsend', p_message: id };
  const message = event.message;
  // 連携コードは、まちがえてグループに送られても残さない。
  const body = message.type === 'text' ? (linkCode(message.text) ? null : message.text) : message.type === 'file' ? message.fileName : null;
  return { ...base, p_kind: 'message', p_message: id, p_type: typeof message.type === 'string' ? message.type : 'other', p_body: typeof body === 'string' ? body : null };
}
export async function validSignature(body: string, signature: string | null, secret: string): Promise<boolean> {
  if (!signature || !secret) return false;
  try {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    return await crypto.subtle.verify('HMAC', key, Uint8Array.from(atob(signature), c => c.charCodeAt(0)), new TextEncoder().encode(body));
  } catch { return false; }
}
export interface ShippingDetails { method?: string; size?: string; dropoff?: string; note?: string; tradeUrl?: string }
export interface BundleItem { itemId: string; serial: string; sku: string }
export interface ShippingPayload { itemId: string; serial: string; sku: string; supplierUrl: string | null; images: string[]; withoutBarcode?: 'size_unset' | 'carrier_instructions'; automatic?: boolean; shipping?: ShippingDetails; bundle?: BundleItem[] }
/** 2026-12-10 まとめて取引（同じ箱）の相手の商品。LINEは1回5通（文1＋画像4）までなので、コードと合わせて画像4枚に収まる1点だけ。 */
export function validBundle(bundle: unknown): bundle is BundleItem[] {
  return Array.isArray(bundle) && bundle.length <= 1 && bundle.every(row => !!row && typeof row === 'object'
    && /^[0-9a-f-]{36}$/.test(String((row as BundleItem).itemId)) && typeof (row as BundleItem).serial === 'string' && !!(row as BundleItem).serial
    && typeof (row as BundleItem).sku === 'string' && !!(row as BundleItem).sku);
}
export function shippingMessages(payload: ShippingPayload) {
  const bundle = payload.bundle == null ? [] : payload.bundle;
  if (!validBundle(bundle)) throw new Error('Incomplete shipping request');
  const imageCount = (payload.withoutBarcode ? 2 : 3) + bundle.length;
  if (!/^[0-9a-f-]{36}$/.test(payload.itemId) || !payload.serial || !payload.sku || !Array.isArray(payload.images) || (payload.automatic === true && !bundle.length ? payload.images.length > 3 : payload.images.length !== imageCount)) throw new Error('Incomplete shipping request');
  const supplier = payload.supplierUrl == null ? null : new URL(payload.supplierUrl);
  if (supplier && (supplier.protocol !== 'https:' || !['auctions.yahoo.co.jp','page.auctions.yahoo.co.jp','paypayfleamarket.yahoo.co.jp','jp.mercari.com','item.mercari.com','fril.jp','item.fril.jp','www.amazon.co.jp','amazon.co.jp'].includes(supplier.hostname))) throw new Error('Invalid supplier URL');
  const images = payload.images.map(value => {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid image URL');
    return { type: 'image', originalContentUrl: url.href, previewImageUrl: url.href };
  });
  const shipping = payload.shipping;
  const trade = shipping?.tradeUrl && /^https:\/\/jp\.mercari\.com\/transaction\/m\d{8,14}$/.test(shipping.tradeUrl) ? shipping.tradeUrl : null;
  const details = [shipping?.method && `配送方法：${shipping.method}`, shipping?.size && `配送サイズ：${shipping.size}`,
    shipping?.dropoff && `発送場所：${shipping.dropoff}`, shipping?.note, trade && `［メルカリ取引画面］${trade}`].filter(Boolean);
  return [{ type: 'text', text: `${bundle.length ? `発送お願いします。\n${bundle.length + 1}点を同じ箱で発送してください（まとめて取引・配送コードは1つ）。` : '発送お願いします。'}\n【${String(payload.serial).toLowerCase()}】\n${payload.sku}\n${bundle.map(row => `【${String(row.serial).toLowerCase()}】（同じ箱）\n${row.sku}\n`).join('')}${details.length ? details.join('\n') + '\n' : ''}${supplier ? `［仕入れ先］${supplier.href}\n` : ''}［納品アプリ］${deliveryOrigin}/?itemId=${payload.itemId}` }, ...images];
}
export function dispatchState(status: number): 'sent' | 'pending' | 'failed' {
  // 409 means this retry key was already accepted; never create a new key.
  return status === 200 || status === 409 ? 'sent' : status === 429 || status >= 500 ? 'pending' : 'failed';
}

export function invoiceApprovalMessages(row: { invoice_id: string; billing_month: string; total: number; staff_name: string; stalled_text?: string | null }) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.invoice_id) ||
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(row.billing_month) ||
      !Number.isSafeInteger(row.total) || row.total <= 0 || !row.staff_name.trim()) {
    throw new Error('Invalid approved invoice');
  }
  const [year, month] = row.billing_month.split('-');
  const url = new URL(deliveryOrigin);
  url.searchParams.set('invoiceMonth', row.billing_month);
  url.searchParams.set('invoiceId', row.invoice_id);
  const messages = [{
    type: 'text',
    text: `${row.staff_name} 様\n${year}年${Number(month)}月分の請求書を承認しました。\n承認金額 ¥${row.total.toLocaleString('ja-JP')}\n［請求書を確認］${url.href}`,
  }];
  // 2通目：承認した時点で、その担当者の手元で作業が止まっている品物（DBで作って控えた文）。
  const stalled = typeof row.stalled_text === 'string' ? row.stalled_text.trim() : '';
  if (stalled) messages.push({ type: 'text', text: stalled.slice(0, 5000) });
  return messages;
}
