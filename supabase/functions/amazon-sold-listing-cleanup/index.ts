// 売れて30日たった商品の、Amazonに残っている出品（SKU）を消す。1日1回の定期処理だけが呼ぶ。
// 対象の選び方は app.amazon_listing_cleanup_candidates、消してよいかの確かめは logic.ts。
// dryRun（何も指定しないとき）は、Amazonを読むだけで、削除も記録もしない。
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { amazonCredentials } from '../_shared/amazonAccounts.ts';
import { expectedSellerIds } from '../_shared/amazonTenant.ts';
import { cleanupBatch, marketplace, type Candidate, type CleanupApi } from './logic.ts';

const endpoint = 'https://sellingpartnerapi-fe.amazon.com';
const account = 'amazon-2';
const expectedSeller = expectedSellerIds({ 'amazon-1': 'A1WI3OGPE43N2T', 'amazon-2': 'A3E7BXJWH9TP11' })[account];
type Obj = Record<string, any>;
const respond = (status: number, body: unknown) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function connect(): Promise<CleanupApi> {
  const c = amazonCredentials(account);
  if (!expectedSeller || c.sellerId !== expectedSeller) throw new Error('出品アカウントの設定が一致しません。');
  const response = await fetch('https://api.amazon.com/auth/o2/token', {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: c.refreshToken, client_id: c.clientId, client_secret: c.clientSecret }),
    signal: AbortSignal.timeout(15000),
  });
  const token = await response.json().catch(() => null);
  if (!response.ok || typeof token?.access_token !== 'string') throw new Error('Amazonの認証に失敗しました。');
  const headers = { 'x-amz-access-token': token.access_token, 'Content-Type': 'application/json', 'user-agent': 'BussanDelivery/1.0' };
  const item = (sku: string, params: Record<string, string>) => endpoint + '/listings/2021-08-01/items/' + encodeURIComponent(c.sellerId) + '/'
    + encodeURIComponent(sku) + '?' + new URLSearchParams({ marketplaceIds: marketplace, ...params });
  // 読むだけの呼び出しは、混み合い（429）のとき1回だけやり直す。削除はやり直さない
  const read = async (url: string) => {
    await wait(250);
    let r = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    if (r.status === 429) { await r.body?.cancel(); await wait(2500); r = await fetch(url, { headers, signal: AbortSignal.timeout(15000) }); }
    return r;
  };
  return {
    async get(sku) {
      const r = await read(item(sku, { includedData: 'summaries,fulfillmentAvailability' }));
      if (r.status === 404) { await r.body?.cancel(); return null; }
      const d = await r.json().catch(() => null);
      if (!r.ok || !d) throw new Error('Amazonの出品を読めません（HTTP ' + r.status + '）。');
      return d;
    },
    async inventory(sku) {
      await wait(400);
      const r = await read(endpoint + '/fba/inventory/v1/summaries?' + new URLSearchParams({
        granularityType: 'Marketplace', granularityId: marketplace, marketplaceIds: marketplace, sellerSkus: sku, details: 'true' }));
      const d = await r.json().catch(() => null);
      if (!r.ok || !Array.isArray(d?.payload?.inventorySummaries)) throw new Error('FBAの在庫を読めません（HTTP ' + r.status + '）。');
      return d.payload.inventorySummaries as Obj[];
    },
    async remove(sku) {
      const r = await fetch(item(sku, { issueLocale: 'ja_JP' }), { method: 'DELETE', headers, signal: AbortSignal.timeout(20000) });
      const d = await r.json().catch(() => null);
      if (!r.ok || !d) throw new Error('Amazonの削除の結果を確認できません（HTTP ' + r.status + '）。');
      return d;
    },
  };
}

export async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') return respond(405, { error: 'POSTのみ利用できます。' });
  const token = req.headers.get('x-amazon-cron-token') ?? '';
  if (!/^[0-9a-f]{64}$/.test(token)) return respond(401, { error: '定期処理の認証が必要です。' });
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    db: { schema: 'app' }, auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: verified, error: authError } = await db.rpc('verify_amazon_cron_token', { p_token: token });
  if (authError || verified !== true) return respond(401, { error: '定期処理の認証に失敗しました。' });
  const input = await req.json().catch(() => null);
  const dryRun = input?.dryRun !== false;
  const started = Date.now();
  const finish = async (result: unknown, error: string | null) => {
    if (!dryRun) await db.rpc('finish_amazon_listing_cleanup', { p_result: result, p_error: error });
  };
  try {
    const { data: settings, error: settingsError } = await db.from('amazon_listing_cleanup_settings').select('enabled,max_deletes').single();
    if (settingsError || !settings) throw new Error('削除の設定を読めません。');
    if (!dryRun && settings.enabled !== true) return respond(200, { state: 'off' });
    const { data, error } = await db.rpc('amazon_listing_cleanup_candidates', { p_limit: 150 });
    if (error || !Array.isArray(data)) throw new Error('対象の商品を読めません。');
    const result = await cleanupBatch(data as Candidate[], {
      api: await connect(),
      hasTime: () => Date.now() - started < 110000,
      record: async (row, state, reason) => {
        const { data: saved, error: saveError } = await db.rpc('record_amazon_listing_cleanup', {
          p_item_id: row.item_id, p_sku: row.sku, p_state: state, p_reason: reason ?? null });
        if (saveError) throw new Error('結果を保存できません。');
        return saved === true;
      },
    }, { dryRun, maxDeletes: dryRun ? 1000 : settings.max_deletes });
    const failed = result.results.filter(r => r.outcome === 'error');
    await finish(result, failed.length ? `${failed.length}件（${failed[0].reason ?? '理由不明'}）` : null);
    return respond(200, result);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : '処理中にエラーが発生しました。';
    await finish(null, message).catch(() => undefined);
    return respond(502, { error: message });
  }
}

if (import.meta.main) Deno.serve(handler);
