import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { deliveryOrigins, friendUrl, groupEvent, hashCode, linkCode, bidReportKind, bidReportReply, validSignature, shippingMessages, dispatchState, invoiceApprovalMessages } from './validation.ts';
import type { ShippingPayload } from './validation.ts';
import QRCode from 'npm:qrcode@1.5.4';
import { prepareShippingMedia } from './media.ts';
import { recoverListingPhotoFiles } from './photo-recovery.ts';
import { selectLinePhotos } from './photo-selection.ts';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  db: { schema: 'app' }, auth: { persistSession: false, autoRefreshToken: false },
});
const accessToken = () => Deno.env.get('LINE_CHANNEL_ACCESS_TOKEN');
const channelSecret = () => Deno.env.get('LINE_CHANNEL_SECRET');
const officialUrl = () => friendUrl(Deno.env.get('LINE_OFFICIAL_ACCOUNT_URL'));
const ready = () => !!(accessToken() && channelSecret());
async function botConnection() {
  const configured = ready();
  if (!configured) return { configured, verified: false, tokenConfigured: !!accessToken(), secretConfigured: !!channelSecret(), officialUrl: null, displayName: null };
  const result = await fetch('https://api.line.me/v2/bot/info', { headers: { Authorization: `Bearer ${accessToken()}` }, signal: AbortSignal.timeout(8000) });
  if (!result.ok) return { configured, verified: false, tokenConfigured: true, secretConfigured: true, officialUrl: null, displayName: null, status: result.status };
  const info = await result.json();
  const url = officialUrl() || (typeof info.basicId === 'string' && /^@[a-zA-Z0-9._-]+$/.test(info.basicId) ? `https://line.me/R/ti/p/${encodeURIComponent(info.basicId)}` : null);
  return { configured, verified: !!url, tokenConfigured: true, secretConfigured: true, officialUrl: url, displayName: typeof info.displayName === 'string' ? info.displayName : null };
}
// Enable only after the three-image preparation pipeline has been verified.
const shippingEnabled = async () => {
  if (!ready()) return false;
  const { data, error } = await admin.from('delivery_line_settings').select('enabled').eq('singleton', true).maybeSingle();
  if (error) throw error;
  return data?.enabled === true;
};
function response(status: number, value: unknown, origin: string | null = null) {
  return new Response(status === 204 ? null : JSON.stringify(value), { status, headers: {
    'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Origin',
    'Access-Control-Allow-Origin': origin && deliveryOrigins.has(origin) ? origin : 'null',
    'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  } });
}
async function rpc(name: string, params: Record<string, unknown> = {}) {
  const result = await admin.rpc(name, params);
  if (result.error) throw result.error;
  return result.data;
}
async function pushLineMessage(recipient: string, messages: ReturnType<typeof shippingMessages>, retryKey: string) {
  const result = await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST', signal: AbortSignal.timeout(8000), headers: {
      Authorization: `Bearer ${accessToken()}`, 'Content-Type': 'application/json', 'X-Line-Retry-Key': retryKey,
    }, body: JSON.stringify({ to: recipient, messages }),
  });
  return result.status;
}
async function dispatchInvoiceApprovals() {
  if (!ready()) return response(503, { processed: 0 });
  const rows = await rpc('claim_invoice_approval_line');
  let sent = 0;
  for (const row of rows) {
    const key = { p_invoice: row.invoice_id, p_lease: row.lease };
    let status: number | null = null;
    let state = 'pending';
    try {
      const messages = invoiceApprovalMessages(row);
      const recipient = await rpc('invoice_approval_line_recipient', key);
      if (typeof recipient === 'string' && /^U[0-9a-f]{32}$/.test(recipient)) {
        status = await pushLineMessage(recipient, messages, row.retry_key);
        state = dispatchState(status);
      }
    } catch { /* Leave the same retry key for network or database failures. */ }
    await rpc('finish_invoice_approval_line', { ...key, p_state: state, p_status: status });
    if (state === 'sent') sent++;
  }
  return response(200, { processed: rows.length, sent });
}
// 2026-12-24：管理者が入れた担当者あての文（作業が止まっている品物）を1通ずつ送る。
async function dispatchStaffNotices() {
  if (!ready()) return response(503, { processed: 0 });
  const rows = await rpc('claim_staff_line_notice');
  let sent = 0;
  for (const row of rows || []) {
    const key = { p_id: row.id, p_lease: row.lease };
    let status: number | null = null;
    let state = 'pending';
    try {
      const text = typeof row.body === 'string' ? row.body.trim() : '';
      if (!text || text.length > 4800) state = 'failed';
      else {
        const recipient = await rpc('staff_line_notice_recipient', key);
        if (typeof recipient === 'string' && /^U[0-9a-f]{32}$/.test(recipient)) {
          status = await pushLineMessage(recipient, [{ type: 'text', text }] as ReturnType<typeof shippingMessages>, row.retry_key);
          state = dispatchState(status);
        }
      }
    } catch { /* Leave the same retry key for network or database failures. */ }
    await rpc('finish_staff_line_notice', { ...key, p_state: state, p_status: status });
    if (state === 'sent') sent++;
  }
  return response(200, { processed: (rows || []).length, sent });
}
async function cleanupCodeImages() {
  // Event-based, bounded cleanup. Product photos and deduplication IDs remain.
  const {data,error} = await admin.from('delivery_line_outbox').select('id').in('state',['sent','cancelled','failed']).is('code_cleaned_at',null).lt('next_attempt_at',new Date(Date.now()-8*86400000).toISOString()).limit(20);
  if (error || !data?.length) return;
  const removed = await admin.storage.from('line-shipping-codes').remove(data.map(row => `${row.id}.png`));
  if (!removed.error) await admin.from('delivery_line_outbox').update({code_cleaned_at:new Date().toISOString(),message_payload:null}).in('id',data.map(row => row.id));
}
// 2026-12-29：グループ名と表示名をLINEから読むだけ。グループへは何も送らない。
async function nameLineGroup(group: string, user: string | null, needs: { group?: boolean; member?: boolean }) {
  const read = async (path: string, key: string) => {
    const result = await fetch(`https://api.line.me/v2/bot/group/${group}/${path}`, { headers: { Authorization: `Bearer ${accessToken()}` }, signal: AbortSignal.timeout(5000) });
    const value = result.ok ? (await result.json())[key] : null;
    return typeof value === 'string' ? value : null;
  };
  try {
    const name = needs.group ? await read('summary', 'groupName') : null;
    if (name) await rpc('name_line_group', { p_group: group, p_name: name });
    const member = needs.member && user ? await read(`member/${user}`, 'displayName') : null;
    if (member) await rpc('name_line_group', { p_group: group, p_name: member, p_user: user });
  } catch { /* The message has committed; names are read again on the next message. */ }
}
async function webhook(req: Request) {
  const raw = await req.text();
  if (raw.length > 262144) return response(413, {});
  if (!await validSignature(raw, req.headers.get('x-line-signature'), channelSecret() || '')) return response(401, {});
  const body = JSON.parse(raw);
  if (!Array.isArray(body.events) || body.events.length > 100) return response(400, {});
  let groupFailed = false;
  for (const event of body.events) {
    // グループの会話は保存だけ。担当者の連携・入札の記録・返事はこれまでどおり個別トークだけ。
    const group = groupEvent(event);
    if (group) {
      if (Math.abs(Date.now() - event.timestamp) > 86400000) continue;
      try {
        const needs = await rpc('record_line_group_event', group as unknown as Record<string, unknown>);
        if ((needs?.group || needs?.member) && accessToken()) {
          // LINEへの応答を待たせない。
          const naming = nameLineGroup(group.p_group, group.p_user, needs);
          const runtime = (globalThis as { EdgeRuntime?: { waitUntil(work: Promise<unknown>): void } }).EdgeRuntime;
          if (runtime) runtime.waitUntil(naming); else await naming;
        }
      } catch { groupFailed = true; /* 個別トークの処理は止めない。 */ }
      continue;
    }
    if (event.source?.type !== 'user' || !/^U[0-9a-f]{32}$/.test(event.source.userId || '') || typeof event.webhookEventId !== 'string' || !event.webhookEventId || event.webhookEventId.length > 128) continue;
    if (!Number.isFinite(event.timestamp) || Math.abs(Date.now() - event.timestamp) > 86400000) continue;
    if (event.type === 'unfollow') {
      await rpc('handle_delivery_line_event', { p_event: event.webhookEventId, p_kind: 'unfollow', p_user: event.source.userId });
    } else if (event.type === 'message' && event.message?.type === 'text') {
      // 2026-12-28：「入札開始」「入札終了」は、つながっている担当者のときだけ日時を記録して返事する。
      const bid = bidReportKind(event.message.text);
      if (bid) {
        const recorded = await rpc('record_staff_bid_report', { p_event: event.webhookEventId, p_user: event.source.userId, p_kind: bid, p_at: new Date(event.timestamp).toISOString() });
        if (recorded && accessToken() && typeof event.replyToken === 'string') {
          try {
            await fetch('https://api.line.me/v2/bot/message/reply', { method: 'POST', signal: AbortSignal.timeout(8000), headers: {
              Authorization: `Bearer ${accessToken()}`, 'Content-Type': 'application/json',
            }, body: JSON.stringify({ replyToken: event.replyToken, messages: [{ type: 'text', text: bidReportReply(bid, new Date(event.timestamp)) }] }) });
          } catch { /* The record has committed; the reply is only a courtesy. */ }
        }
        continue;
      }
      const code = linkCode(event.message.text);
      if (!code) continue;
      const linked = await rpc('handle_delivery_line_event', { p_event: event.webhookEventId, p_kind: 'link', p_user: event.source.userId, p_hash: await hashCode(code) });
      // Only confirm successful, first-time consumption. The app remains the
      // source of truth if LINE's reply API times out; no duplicate push fallback.
      if (linked && accessToken() && typeof event.replyToken === 'string') {
        try {
          await fetch('https://api.line.me/v2/bot/message/reply', { method: 'POST', signal: AbortSignal.timeout(8000), headers: {
            Authorization: `Bearer ${accessToken()}`, 'Content-Type': 'application/json',
          }, body: JSON.stringify({ replyToken: event.replyToken, messages: [{ type: 'text', text: '納品担当者との連携が完了しました。納品アプリの通知設定で確認できます。' }] }) });
        } catch { /* Linking has committed. Do not replay or log private payloads. */ }
      }
    }
  }
  // 保存できなかった会話があれば、LINEに再送してもらえるようにエラーを返す（同じ発言は二重に残らない）。
  if (groupFailed) { console.error('delivery-line group message was not saved'); return response(500, {}); }
  return response(200, {});
}
Deno.serve(async req => {
  const origin = req.headers.get('Origin');
  if (req.method === 'OPTIONS') return response(origin && deliveryOrigins.has(origin) ? 204 : 403, {}, origin);
  if (req.method !== 'POST') return response(405, {});
  try {
    // This public route is authenticated using LINE's signature, not user JWTs.
    if (new URL(req.url).pathname.endsWith('/webhook')) return await webhook(req);
    const body = await req.json();
    if (body.action === 'dispatch' || body.action === 'dispatch-invoice-approvals' || body.action === 'dispatch-staff-notices' || body.action === 'connection' || body.action === 'recover-listing-photo-files' || body.action === 'select-line-photos') {
      const config = await rpc('delivery_push_config');
      if (!req.headers.get('x-delivery-dispatch') || req.headers.get('x-delivery-dispatch') !== config.delivery_push_dispatch_token) return response(401, {});
      if (body.action === 'dispatch-invoice-approvals') return await dispatchInvoiceApprovals();
      if (body.action === 'dispatch-staff-notices') return await dispatchStaffNotices();
      if (body.action === 'recover-listing-photo-files') return response(200, await recoverListingPhotoFiles({admin,itemId:body.itemId,sources:body.sources}));
      if (body.action === 'connection') return response(200, await botConnection());
      const selectPhotos = (itemId?:string) => selectLinePhotos({admin,itemId,apiKey:Deno.env.get('GEMINI_API_KEY'),model:Deno.env.get('GEMINI_PHOTO_MODEL')||Deno.env.get('GEMINI_KEYWORDS_MODEL')||'gemini-3.5-flash-lite'});
      if (body.action === 'select-line-photos') return response(200, await selectPhotos(body.itemId));
      if (!await shippingEnabled()) return response(200, { configured: false, processed: 0 });
      // Save automatic roles before claiming fresh message payloads. Failure is
      // retried independently and never blocks the existing LINE fallback.
      await selectPhotos().catch(()=>{});
      const rows = await rpc('claim_delivery_line');
      let sent = 0;
      for (const row of rows || []) {
        let state = 'cancelled', status: number | null = null;
        if (row.eligible) {
          // Build fresh media only from the current trade. Preserve any already
          // prepared payload and retry key on transport retries.
          try {
            let payload: ShippingPayload;
            if (row.payload.media) {
              try { payload = await prepareShippingMedia({ admin, media: row.payload.media, deliveryId: row.id, QRCode }); }
              catch {
                // Nothing has been sent to LINE. Retry preparation on the existing outbox.
                await rpc('finish_delivery_line', { p_id: row.id, p_lease: row.lease, p_state: 'pending', p_status: null });
                continue;
              }
            } else payload = row.payload as ShippingPayload;
            const messages = shippingMessages(payload);
            // Recheck the current trade and assignee before the LINE request.
            if (!await rpc('prepare_delivery_line_message', { p_id: row.id, p_lease: row.lease, p_messages: payload })) {
              await rpc('finish_delivery_line', { p_id: row.id, p_lease: row.lease, p_state: 'cancelled', p_status: null });
              continue;
            }
            // A deliberate resend gets a new key; transport retries of that
            // resend keep the same key from the outbox row.
            const retryKey = row.payload.lineRetryKey;
            if (typeof retryKey !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(retryKey)) throw new Error('Missing LINE retry key');
            try {
              status = await pushLineMessage(row.recipient, messages, retryKey);
              state = dispatchState(status);
            } catch { state = 'pending'; }
          } catch { state = 'failed'; }
        }
        if (state === 'sent') sent++;
        await rpc('finish_delivery_line', { p_id: row.id, p_lease: row.lease, p_state: state, p_status: status });
      }
      if (rows.length === 2) await rpc('kick_delivery_line');
      await cleanupCodeImages().catch(() => {});
      return response(200, { processed: rows.length, sent });
    }
    if (!origin || !deliveryOrigins.has(origin)) return response(403, {});
    const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
    if (!token) return response(401, {}, origin);
    const { data: user, error: authError } = await admin.auth.getUser(token);
    if (authError || !user.user) return response(401, {}, origin);
    const profile = await admin.from('profiles').select('staff_id').eq('user_id', user.user.id).maybeSingle();
    if (profile.error) throw profile.error;
    const staff = await admin.from('staff').select('id,role,is_active').eq('id', profile.data?.staff_id || '').maybeSingle();
    if (staff.error) throw staff.error;
    if (!staff.data?.is_active || !['admin','purchaser','deliverer'].includes(staff.data.role)) return response(403, {}, origin);
    const staffId = staff.data.id;
    if (body.action === 'status') {
      const connection = await botConnection();
      const link = await admin.from('delivery_line_links').select('linked_at,blocked').eq('staff_id', staffId).maybeSingle();
      if (link.error) throw link.error;
      return response(200, { configured: connection.verified, officialUrl: connection.officialUrl, linked: !!link.data, blocked: link.data?.blocked ?? false, shippingEnabled: await shippingEnabled() }, origin);
    }
    if (body.action === 'issue') {
      if (!ready()) return response(503, { error: 'LINE公式アカウントの接続設定が必要です。' }, origin);
      const code = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
      try { await rpc('issue_delivery_line_code', { p_staff: staffId, p_hash: await hashCode(code) }); }
      catch { return response(429, { error: '少し待ってから再度お試しください。' }, origin); }
      return response(200, { message: `連携 ${code}`, expiresAt: new Date(Date.now() + 600000).toISOString() }, origin);
    }
    if (body.action === 'unlink') {
      await rpc('unlink_delivery_line', { p_staff: staffId });
      return response(200, { unlinked: true }, origin);
    }
    return response(400, {}, origin);
  } catch {
    console.error('delivery-line request failed'); // No tokens, codes, LINE IDs or images.
    return response(500, { error: 'LINE連携の処理に失敗しました。再度お試しください。' }, origin);
  }
});
