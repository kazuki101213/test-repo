// 2026-12-02 ユーザー指示：「2555を一旦出品取り消しして、Amazonからも出品取り消しにして」（付属品を間違えて写真を撮り直すため）。
// 出品受付済み・FBA納品前の1件だけ、AmazonのSKU（出品）を削除し、アプリの受付を取り消す内部用の処理。
// 守ること：FBAの在庫が0、Amazonで購入可能（BUYABLE）でない、アプリの納品プランに入っていない、商品登録前、受付とSKUが一致。
// どれか1つでも違えば何もしない。管理者の内部トークン（x-delivery-dispatch）でだけ動く。
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { amazonCredentials, type AmazonAccountId } from '../_shared/amazonAccounts.ts';

const marketplace = 'A1VC38T7YXB528', endpoint = 'https://sellingpartnerapi-fe.amazon.com';
type Obj = Record<string, any>;
const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers });
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
class Stop extends Error { constructor(public status: number, message: string) { super(message); } }

export type WithdrawApi = {
  sellerId: string;
  get: (sku: string) => Promise<Obj | null>;
  fbaQuantity: (sku: string) => Promise<number | null>;
  remove: (sku: string) => Promise<Obj>;
};

async function amazon(id: AmazonAccountId): Promise<WithdrawApi> {
  const c = amazonCredentials(id);
  const tr = await fetch('https://api.amazon.com/auth/o2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken }), signal: AbortSignal.timeout(15000) });
  const t = await tr.json().catch(() => null); if (!tr.ok || !t?.access_token) throw new Stop(502, 'Amazonの認証に失敗しました。');
  const h = { 'x-amz-access-token': t.access_token, 'Content-Type': 'application/json', 'user-agent': 'BussanDelivery/1.0' };
  const item = (sku: string) => endpoint + '/listings/2021-08-01/items/' + encodeURIComponent(c.sellerId) + '/' + encodeURIComponent(sku);
  return {
    sellerId: c.sellerId,
    async get(sku) {
      const r = await fetch(item(sku) + '?' + new URLSearchParams({ marketplaceIds: marketplace, includedData: 'summaries,fulfillmentAvailability' }), { headers: h, signal: AbortSignal.timeout(15000) });
      if (r.status === 404) return null;
      const d = await r.json().catch(() => null); if (!r.ok || !d) throw new Stop(502, 'Amazonの出品を読めません（HTTP ' + r.status + '）。'); return d;
    },
    async fbaQuantity(sku) {
      const r = await fetch(endpoint + '/fba/inventory/v1/summaries?' + new URLSearchParams({ granularityType: 'Marketplace', granularityId: marketplace, marketplaceIds: marketplace, sellerSkus: sku, details: 'false' }), { headers: h, signal: AbortSignal.timeout(15000) });
      const d = await r.json().catch(() => null); if (!r.ok || !d) throw new Stop(502, 'FBAの在庫を読めません（HTTP ' + r.status + '）。');
      if (!Array.isArray(d.payload?.inventorySummaries)) throw new Stop(502, 'FBAの在庫を確認できません。');
      const rows = d.payload.inventorySummaries.filter((v: Obj) => v.sellerSku === sku);
      if (!rows.length || rows.some((v: Obj) => !Number.isSafeInteger(v.totalQuantity) || v.totalQuantity < 0)) throw new Stop(502, 'このSKUのFBA在庫数を確認できません。');
      return rows.reduce((s: number, v: Obj) => s + v.totalQuantity, 0);
    },
    async remove(sku) {
      const r = await fetch(item(sku) + '?' + new URLSearchParams({ marketplaceIds: marketplace, issueLocale: 'ja_JP' }), { method: 'DELETE', headers: h, signal: AbortSignal.timeout(20000) });
      const d = await r.json().catch(() => null); if (!r.ok || !d) throw new Stop(502, 'Amazonが削除を受け付けませんでした（HTTP ' + r.status + '）。'); return d;
    },
  };
}

export async function withdrawListing(db: any, input: Obj, connect: (id: AmazonAccountId) => Promise<WithdrawApi> = amazon) {
  if (input?.action !== 'withdraw-listing' || !uuid(input.itemId) || !uuid(input.requestId) || typeof input.expectedSku !== 'string' || typeof input.reason !== 'string' || !input.reason.trim())
    throw new Stop(400, '対象の商品・受付・SKU・理由を指定してください。');
  const { data: item, error: itemError } = await db.from('items').select('id,sku,status,sales_channel,is_accessory').eq('id', input.itemId).single();
  if (itemError || !item) throw new Stop(404, '商品が見つかりません。');
  const { data: r, error: rError } = await db.from('amazon_listing_submissions').select('*').eq('request_id', input.requestId).eq('item_id', item.id).maybeSingle();
  if (rError || !r) throw new Stop(404, '出品受付が見つかりません。');
  if (item.sku !== input.expectedSku || r.sku !== item.sku || item.status !== '商品登録前' || item.is_accessory || !/^FBA[12]$/.test(item.sales_channel ?? '') || !['accepted', 'uncertain', 'verified'].includes(r.state))
    throw new Stop(409, '商品・受付の状態が取消の条件と合いません。');
  const { data: inbound, error: inboundError } = await db.from('fba_inbound_items').select('item_id').eq('item_id', item.id).limit(1);
  if (inboundError) throw new Stop(503, '納品プランを確認できません。');
  if (inbound?.length) throw new Stop(409, 'FBAの納品プランに入っているため取り消せません。');
  const api = await connect(r.account_id);
  if (api.sellerId !== r.seller_id) throw new Stop(409, '受付時の出品者と一致しません。');
  // FBAの在庫は、Amazonに出品が残っていてもいなくても必ず0を確かめる
  if ((await api.fbaQuantity(r.sku)) !== 0) throw new Stop(409, 'FBAに在庫があるため取り消せません。');
  const before = await api.get(r.sku);
  if (before) {
    const summary = (before.summaries ?? []).find((s: Obj) => s.marketplaceId === marketplace);
    if (!summary || !Array.isArray(summary.status) || summary.asin !== r.asin) throw new Stop(409, 'Amazonの出品の状態・ASINを確認できないため取り消せません。');
    if (summary.status.includes('BUYABLE')) throw new Stop(409, 'Amazonで購入できる状態のため取り消せません。');
  }
  // 先に受付を「取消中」にして（同じ受付への二重操作を防ぐ）、Amazonが削除を受け付けなければ元に戻す
  const reason = input.reason.trim().slice(0, 200);
  const { data: reserved, error: reserveError } = await db.from('amazon_listing_submissions')
    .update({ state: 'failed', note: 'ユーザー指示で出品取消中（Amazonの出品を削除中）：' + reason })
    .eq('request_id', r.request_id).eq('state', r.state).select('request_id').maybeSingle();
  if (reserveError || !reserved) throw new Stop(409, '受付が変更されています。開き直してください。');
  if (!before) {
    // もともとAmazonに出品が無い：確保したあとにもう一度読み、無いことを確かめる
    const again = await api.get(r.sku).catch(() => undefined);
    if (again !== null) {
      const { data: back } = await db.from('amazon_listing_submissions').update({ state: r.state, note: r.note }).eq('request_id', r.request_id).eq('state', 'failed').select('request_id').maybeSingle();
      throw new Stop(409, 'Amazonの出品の状態が変わったため取り消しませんでした' + (back ? '（受付は元に戻しました）。' : '（受付を元に戻せませんでした。受付を確認してください）。'));
    }
  }
  if (before) {
    // 確保したあとにもう一度Amazonを読み、購入可能になっていないか・ASINが同じかを確かめてから消す
    const again = await api.get(r.sku).catch(() => undefined);
    const againSummary = again ? (again.summaries ?? []).find((s: Obj) => s.marketplaceId === marketplace) : null;
    if (again === undefined || (again && (!againSummary || !Array.isArray(againSummary.status) || againSummary.asin !== r.asin || againSummary.status.includes('BUYABLE')))) {
      const { data: back } = await db.from('amazon_listing_submissions').update({ state: r.state, note: r.note }).eq('request_id', r.request_id).eq('state', 'failed').select('request_id').maybeSingle();
      throw new Stop(409, 'Amazonの出品の状態が変わったため取り消しませんでした' + (back ? '（受付は元に戻しました）。' : '（受付を元に戻せませんでした。受付を確認してください）。'));
    }
    if (again) {
      // 消す直前にFBAの在庫も読み直す（0でなければ・読めなければ受付を戻して中止）
      const qty = await api.fbaQuantity(r.sku).catch(() => null);
      if (qty !== 0) {
        const { data: back } = await db.from('amazon_listing_submissions').update({ state: r.state, note: r.note }).eq('request_id', r.request_id).eq('state', 'failed').select('request_id').maybeSingle();
        throw new Stop(409, 'FBAの在庫を0と確認できないため取り消しませんでした' + (back ? '（受付は元に戻しました）。' : '（受付を元に戻せませんでした。受付を確認してください）。'));
      }
      let result: Obj | null = null, unknown = false;
      try { result = await api.remove(r.sku); } catch { unknown = true; }
      if (unknown) {
        // 通信の失敗など結果が分からないときは「取消中」のまま残し、Amazonの出品を確かめ直せるようにする
        const { data: noted } = await db.from('amazon_listing_submissions').update({ note: 'ユーザー指示で出品取消中（Amazonの削除結果を確認できず。Amazonの出品を確かめてください）：' + reason }).eq('request_id', r.request_id).eq('state', 'failed').select('request_id').maybeSingle();
        return { withdrawn: false, sku: r.sku, amazonDeleted: 'unknown', noteSaved: !!noted };
      }
      if (result?.status !== 'ACCEPTED' || (result?.issues ?? []).some((i: Obj) => i.severity === 'ERROR')) {
        // Amazonがはっきり断ったときだけ元に戻す
        const { data: back } = await db.from('amazon_listing_submissions').update({ state: r.state, note: r.note }).eq('request_id', r.request_id).eq('state', 'failed').select('request_id').maybeSingle();
        throw new Stop(422, 'Amazonが削除を受け付けませんでした' + (back ? '（受付は元に戻しました）。' : '（受付を元に戻せませんでした。受付を確認してください）。'));
      }
    }
  }
  let after: Obj | null | 'unknown' = 'unknown'; try { after = await api.get(r.sku); } catch { /* 削除は非同期のことがある */ }
  const { data: noted, error: noteError } = await db.from('amazon_listing_submissions').update({ note: 'ユーザー指示で出品取消（Amazonの出品を削除' + (after === null || !before ? '・確認済み' : '・受付済み') + '）：' + reason })
    .eq('request_id', r.request_id).eq('state', 'failed').select('request_id').maybeSingle();
  return { withdrawn: true, sku: r.sku, amazonDeleted: before ? (after === null ? 'confirmed' : 'accepted') : 'already-absent', noteSaved: !noteError && !!noted };
}

export async function handler(req: Request): Promise<Response> {
  try {
    if (req.method !== 'POST') return respond(405, { error: 'POSTのみ利用できます。' });
    const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false }, db: { schema: 'app' } });
    const token = req.headers.get('x-delivery-dispatch');
    const { data: config, error } = await db.rpc('delivery_push_config');
    if (error || !token || token !== config?.delivery_push_dispatch_token) return respond(401, { error: '内部認証が必要です。' });
    return respond(200, await withdrawListing(db, await req.json().catch(() => null)));
  } catch (e) {
    return respond(e instanceof Stop ? e.status : 502, { error: e instanceof Stop ? e.message : 'Amazonとの通信結果を確認できません。' });
  }
}
if (import.meta.main) Deno.serve(handler);
