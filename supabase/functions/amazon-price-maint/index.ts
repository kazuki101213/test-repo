// 2026-12-01 ユーザー依頼：商品リストより安くAmazonに出ている出品の価格を読む・戻す（定期実行と同じ認証）。
// read：{action:'read', account, skus[]} → 今の通常価格。write：{action:'write', account, sku, expected, price} → expectedと一致したときだけ変える。
// 2026-12-02：本番（v1）にだけあったため、本番の中身をそのままリポジトリへ保存した。
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { amazonCredentials, type AmazonAccountId } from '../_shared/amazonAccounts.ts';
const marketplace = 'A1VC38T7YXB528', endpoint = 'https://sellingpartnerapi-fe.amazon.com';
type Obj = Record<string, any>;
const respond = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });
const isYen = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const offersOf = (l: Obj): Obj[] => Array.isArray(l.attributes?.purchasable_offer) ? l.attributes.purchasable_offer : [];
function offerIndex(l: Obj) { const idx = offersOf(l).map((o, i) => ({ o, i })).filter(({ o }) => o.currency === 'JPY' && (o.audience === 'ALL' || o.audience === undefined) && (!o.marketplace_id || o.marketplace_id === marketplace)); return idx.length === 1 ? idx[0].i : -1; }
function listingPrice(l: Obj): number | null { const i = offerIndex(l); if (i < 0) return null; const p = offersOf(l)[i].our_price; if (!Array.isArray(p) || p.length !== 1 || !Array.isArray(p[0]?.schedule) || p[0].schedule.length !== 1) return null; const s = p[0].schedule[0]; return !s.start_at && !s.end_at && isYen(s.value_with_tax) ? s.value_with_tax : null; }
async function api(id: AmazonAccountId) {
  const c = amazonCredentials(id);
  const tr = await fetch('https://api.amazon.com/auth/o2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken }) });
  const t = await tr.json(); if (!t?.access_token) throw new Error('認証失敗');
  const base = '/listings/2021-08-01/items/' + encodeURIComponent(c.sellerId);
  const call = async (path: string, params: URLSearchParams, body?: object) => { const r = await fetch(endpoint + path + '?' + params, { method: body ? 'PATCH' : 'GET', headers: { 'x-amz-access-token': t.access_token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const d = await r.json().catch(() => null); if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + JSON.stringify(d?.errors ?? d).slice(0, 300)); return d as Obj; };
  return {
    get: (sku: string) => call(base + '/' + encodeURIComponent(sku), new URLSearchParams({ marketplaceIds: marketplace, includedData: 'summaries,attributes,fulfillmentAvailability' })),
    patch: (sku: string, body: object) => call(base + '/' + encodeURIComponent(sku), new URLSearchParams({ marketplaceIds: marketplace, issueLocale: 'ja_JP' }), body),
  };
}
Deno.serve(async (req) => {
  if (req.method !== 'POST') return respond(405, { error: 'POSTのみ' });
  const token = req.headers.get('x-amazon-cron-token') ?? '';
  if (!/^[0-9a-f]{64}$/.test(token)) return respond(401, { error: '認証が必要' });
  const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false }, db: { schema: 'app' } });
  const { data: ok } = await service.rpc('verify_amazon_cron_token', { p_token: token });
  if (ok !== true) return respond(401, { error: '認証失敗' });
  const b = await req.json().catch(() => ({}));
  const account: AmazonAccountId = b.account === 'amazon-1' ? 'amazon-1' : 'amazon-2';
  try {
    const a = await api(account);
    if (b.action === 'read') {
      const skus = (Array.isArray(b.skus) ? b.skus : []).filter((s: unknown) => typeof s === 'string').slice(0, 60);
      const rows = [];
      for (const sku of skus) {
        try { const l = await a.get(sku); const s = l.summaries?.find((x: Obj) => x.marketplaceId === marketplace); rows.push({ sku, price: listingPrice(l), asin: s?.asin, status: s?.status, qty: (l.fulfillmentAvailability ?? []).map((f: Obj) => [f.fulfillmentChannelCode, f.quantity]) }); }
        catch (e) { rows.push({ sku, error: e instanceof Error ? e.message : String(e) }); }
        await new Promise(r => setTimeout(r, 250));
      }
      return respond(200, { rows });
    }
    if (b.action === 'write') {
      if (typeof b.sku !== 'string' || !isYen(b.expected) || !isYen(b.price)) return respond(400, { error: '指定が不正' });
      const l = await a.get(b.sku); const now = listingPrice(l);
      if (now !== b.expected) return respond(409, { error: '今の価格が想定と違う', now });
      const offers = structuredClone(offersOf(l)); offers[offerIndex(l)].our_price[0].schedule[0].value_with_tax = b.price;
      const productType = l.summaries?.find((s: Obj) => s.marketplaceId === marketplace)?.productType || 'PRODUCT';
      const r = await a.patch(b.sku, { productType, patches: [{ op: 'replace', path: '/attributes/purchasable_offer', value: offers }] });
      await new Promise(res => setTimeout(res, 3000));
      let after = null; try { after = listingPrice(await a.get(b.sku)); } catch { /* 受付後の読み直し失敗は再送しない */ }
      return respond(200, { status: r.status, issues: r.issues, before: now, after });
    }
    return respond(400, { error: 'actionが不正' });
  } catch (e) { return respond(502, { error: e instanceof Error ? e.message : String(e) }); }
});
