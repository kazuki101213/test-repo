// 2026-12-02 ユーザー指定：Amazonが受け取る前の出品だけ、Amazonの出品価格を在庫の販売予定金額（商品リストの価格に連動）に合わせる。
// 受領後・出品中の商品は変えない。対象の選び方は app.amazon_price_follow_due（受領済みかは納品プランの受領数で判定）。
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { amazonCredentials, type AmazonAccountId } from '../_shared/amazonAccounts.ts';
import { listingPrice, pricePatch } from '../amazon-listing-price/index.ts';

const marketplace = 'A1VC38T7YXB528', endpoint = 'https://sellingpartnerapi-fe.amazon.com';
type Obj = Record<string, any>;
type Due = { item_id: string; sku: string; account_id: string; asin: string | null; planned_price: number; known_price: number | null };
const respond = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });

/** 読んだAmazonの出品に対して何をするか（外部と通信しない部分） */
export function plan(due: Due, listing: Obj): { action: 'same' | 'write' | 'skip'; now: number | null; reason?: string } {
  const summary = listing.summaries?.find((s: Obj) => s.marketplaceId === marketplace);
  if (!summary || listing.sku !== due.sku) return { action: 'skip', now: null, reason: 'Amazonの出品が見つからない' };
  if (due.asin && summary.asin !== due.asin) return { action: 'skip', now: null, reason: 'ASINが違う' };
  const now = listingPrice(listing);
  if (now === null) return { action: 'skip', now, reason: '通常価格を一意に読めない' };
  return now === due.planned_price ? { action: 'same', now } : { action: 'write', now };
}

async function amazon(id: AmazonAccountId) {
  const c = amazonCredentials(id);
  const tr = await fetch('https://api.amazon.com/auth/o2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken }), signal: AbortSignal.timeout(15000) });
  const t = await tr.json().catch(() => null); if (!t?.access_token) throw new Error('Amazonの認証に失敗');
  const base = '/listings/2021-08-01/items/' + encodeURIComponent(c.sellerId);
  const call = async (path: string, params: URLSearchParams, body?: object) => {
    const r = await fetch(endpoint + path + '?' + params, { method: body ? 'PATCH' : 'GET', headers: { 'x-amz-access-token': t.access_token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
    const d = await r.json().catch(() => null); if (!r.ok) throw new Error('HTTP ' + r.status); return d as Obj;
  };
  return {
    get: (sku: string) => call(base + '/' + encodeURIComponent(sku), new URLSearchParams({ marketplaceIds: marketplace, includedData: 'summaries,attributes' })),
    patch: (sku: string, body: object) => call(base + '/' + encodeURIComponent(sku), new URLSearchParams({ marketplaceIds: marketplace, issueLocale: 'ja_JP' }), body),
  };
}

export async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') return respond(405, { error: 'POSTのみ' });
  const token = req.headers.get('x-amazon-cron-token') ?? '';
  if (!/^[0-9a-f]{64}$/.test(token)) return respond(401, { error: '認証が必要' });
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false }, db: { schema: 'app' } });
  const { data: ok } = await db.rpc('verify_amazon_cron_token', { p_token: token });
  if (ok !== true) return respond(401, { error: '認証失敗' });
  const { data: due, error } = await db.rpc('amazon_price_follow_due', { p_limit: 10 });
  if (error) return respond(503, { error: '対象を読めない' });
  const apis = new Map<string, Awaited<ReturnType<typeof amazon>>>(), results: Obj[] = [];
  for (const d of (due ?? []) as Due[]) {
    const save = (price: number | null, lastError: string | null) => db.from('amazon_price_follow').upsert({
      item_id: d.item_id, sku: d.sku, account_id: d.account_id, price, checked_at: new Date().toISOString(),
      last_error: lastError, retry_at: lastError ? new Date(Date.now() + 3600000).toISOString() : null,
    });
    try {
      if (d.account_id !== 'amazon-1' && d.account_id !== 'amazon-2') throw new Error('アカウント不明');
      if (!apis.has(d.account_id)) apis.set(d.account_id, await amazon(d.account_id));
      const api = apis.get(d.account_id)!;
      const listing = await api.get(d.sku), p = plan(d, listing);
      if (p.action === 'skip') { await save(null, p.reason!); results.push({ sku: d.sku, skip: p.reason }); continue; }
      if (p.action === 'same') { await save(p.now, null); results.push({ sku: d.sku, same: p.now }); continue; }
      const r = await api.patch(d.sku, pricePatch(listing, d.planned_price));
      if (r.status !== 'ACCEPTED' || r.issues?.some((i: Obj) => i.severity === 'ERROR')) throw new Error('Amazonが受け付けない');
      await new Promise(res => setTimeout(res, 2000));
      let verified = false; try { verified = listingPrice(await api.get(d.sku)) === d.planned_price; } catch { /* 受付済みの変更は再送しない */ }
      await db.from('amazon_price_follow_log').insert({ item_id: d.item_id, sku: d.sku, account_id: d.account_id, before_price: p.now, after_price: d.planned_price, verified });
      await save(d.planned_price, null);
      results.push({ sku: d.sku, before: p.now, after: d.planned_price, verified });
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      await save(null, m); results.push({ sku: d.sku, error: m });
    }
    await new Promise(res => setTimeout(res, 300));
  }
  return respond(200, { results });
}
if (import.meta.main) Deno.serve(handler);
