export function validSubscription(value: unknown): value is { endpoint: string; keys: { p256dh: string; auth: string } } {
  if (!value || typeof value !== 'object') return false;
  const sub = value as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof sub.endpoint !== 'string' || sub.endpoint.length > 4096 || !sub.keys) return false;
  try {
    const url = new URL(sub.endpoint);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return false;
    if (!url.hostname.endsWith('.push.apple.com') && !['fcm.googleapis.com', 'updates.push.services.mozilla.com'].includes(url.hostname)) return false;
    if (typeof sub.keys.p256dh !== 'string' || typeof sub.keys.auth !== 'string') return false;
    if (!/^[A-Za-z0-9_-]+={0,2}$/.test(sub.keys.p256dh) || !/^[A-Za-z0-9_-]+={0,2}$/.test(sub.keys.auth)) return false;
    const decode = (text: string) => atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    const key = decode(sub.keys.p256dh);
    return key.length === 65 && key.charCodeAt(0) === 4 && decode(sub.keys.auth).length === 16;
  } catch { return false; }
}

// 3アプリ化（2026-12-17）：アプリごとに許可する配信元を環境変数で足せる。未設定なら今までの値だけ。
const envList = (name: string): string[] => {
  let raw = '';
  try { raw = (globalThis as { Deno?: { env: { get(key: string): string | undefined } } }).Deno?.env.get(name) ?? ''; }
  catch { raw = ''; } // 環境変数を読む許可がない所（テストなど）は、設定なしとして扱う。
  return raw.split(',').map(value => value.trim()).filter(Boolean);
};
const deliveryHosts = ['https://test-repo-delivery.vercel.app/', 'https://bussan-delivery.vercel.app/', ...envList('DELIVERY_APP_URLS')];
export const pushContact = envList('PUSH_CONTACT_URL')[0] ?? 'https://test-repo-delivery.vercel.app/';

export const appBaseUrls: Record<'admin' | 'delivery', readonly string[]> = {
  admin: ['https://bussan-admin.vercel.app/', ...deliveryHosts, 'https://kazuki101213.github.io/test-repo/admin/', 'http://localhost:5173/', ...envList('ADMIN_APP_URLS')],
  delivery: [...deliveryHosts, 'https://kazuki101213.github.io/test-repo/delivery/', 'http://localhost:5174/'],
};

export function notificationPayload(row: { app_kind: string; kind: string; lot_seq: number; delivery_id?: string; item_id?: string; task_id?: string; invoice_staff_id?: string; billing_month?: string; owner_name?: string; task_name?: string; listing_request_title?: string | null; reply_task_kind?: string }) {
  if (row.app_kind === 'delivery') {
    const isMessage = row.kind === 'reply' || row.kind === 'malfunction_return';
    const tag = isMessage && row.delivery_id ? `delivery-message-${row.delivery_id}` : `delivery-${row.item_id}-${row.kind}`;
    const body = row.kind === 'reply' && row.reply_task_kind === '仕入先確認'
      ? `【${row.lot_seq}】仕入先確認のメッセージが届きました。`
      : notificationBody(row.kind, row.lot_seq, row.listing_request_title);
    return { body, itemId: row.item_id, tag };
  }
  if (row.kind === 'malfunction_message') {
    return {
      body: `【${row.lot_seq}】動作不良への返信があります。`,
      kind: 'malfunction',
      itemId: row.item_id,
      tag: `admin-malfunction-message-${row.task_id || row.item_id}`,
    };
  }
  if (row.kind === 'buyer_message') {
    return { body: `${row.lot_seq ? `【${row.lot_seq}】` : ''}Amazonの購入者（${row.task_name || '購入者'}様）から連絡がありました。`, kind: 'buyer_message', itemId: row.item_id, taskId: row.task_id, tag: `admin-buyer-message-${row.task_id}` };
  }
  if (row.kind === 'bid_days_off') {
    return { body: row.task_name || '入札できない日が届きました。', kind: 'bid_days_off', billingMonth: row.billing_month, tag: `admin-bid-days-off-${row.billing_month}` };
  }
  if (row.kind === 'sale') {
    return { body: row.task_name || '商品が売れました。', kind: 'sale', itemId: row.item_id, tag: `admin-sale-${row.task_id}` };
  }
  const docs = ['invoice','receipts'].includes(row.kind);
  const body = row.kind === 'malfunction' ? `【${row.lot_seq}】動作不良の報告が届きました。`
    : row.kind === 'packing_photo' ? `【${row.lot_seq}】梱包が追加されました。`
    : row.kind === 'photo_review' ? `【${row.lot_seq}】写真確認のタスクが追加されました。`
    : row.kind === 'action' ? `【${row.lot_seq}】${row.task_name?.includes('ヤフオク') ? 'ヤフオク販売' : row.task_name || '作業'}のタスクが追加されました。`
    : `【${row.billing_month?.slice(0,7)}】${row.owner_name || '担当者'}の書類確認タスクが追加されました。`;
  return { body, kind: row.kind, itemId: row.item_id, taskId: row.task_id, invoiceStaffId: row.invoice_staff_id, billingMonth: row.billing_month,
    tag: docs ? `admin-docs-${row.invoice_staff_id}-${row.billing_month}` : `admin-${row.task_id || row.item_id}-${row.kind}` };
}

export function notificationBody(kind: string, lot: number, listingRequestTitle?: string | null): string {
  if (kind === 'shipping') return `【${lot}】発送お願いします。`;
  if (kind === 'photo_return') return `【${lot}】商品写真の修正お願いします。`;
  if (kind === 'malfunction_return') return `【${lot}】動作不良への返信があります。`;
  if (kind === 'reply') return `【${lot}】動作不良への返信があります。`;
  if (kind === 'photo') return `【${lot}】${listingRequestTitle || '出品お願いします。'}`;
  return `【${lot}】新しい担当商品が追加されました。`;
}
