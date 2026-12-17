import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { amazonCredentials } from '../_shared/amazonAccounts.ts';
import { accountForFba, externalFbaListingFound, marketplace, type CheckItem } from './logic.ts';

const endpoint = 'https://sellingpartnerapi-fe.amazon.com';
const expectedSeller = { 'amazon-1': 'A1WI3OGPE43N2T', 'amazon-2': 'A3E7BXJWH9TP11' } as const;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

async function getListing(account: 'amazon-1' | 'amazon-2', sku: string) {
  const c = amazonCredentials(account);
  if (c.sellerId !== expectedSeller[account]) throw new Error('販売先とAmazon出品者IDの設定が一致しません。');
  const t = await fetch('https://api.amazon.com/auth/o2/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken }),
    signal: AbortSignal.timeout(15000),
  });
  const token = await t.json().catch(() => null);
  if (!t.ok || !token?.access_token) throw new Error('Amazonの認証に失敗しました。');
  const params = new URLSearchParams({ marketplaceIds: marketplace, issueLocale: 'ja_JP', includedData: 'summaries,attributes,issues,fulfillmentAvailability' });
  const r = await fetch(endpoint + '/listings/2021-08-01/items/' + encodeURIComponent(c.sellerId) + '/' + encodeURIComponent(sku) + '?' + params, {
    headers: { 'x-amz-access-token': token.access_token, 'user-agent': 'BussanDelivery/1.0 (Language=TypeScript; Platform=Supabase)' },
    signal: AbortSignal.timeout(20000),
  });
  if (r.status === 404) { await r.body?.cancel().catch(() => {}); return null; }
  const data = await r.json().catch(() => null);
  if (!r.ok || !data || typeof data !== 'object') throw new Error('Amazonの出品を確認できませんでした（HTTP ' + r.status + '）。');
  return data as Record<string, unknown>;
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json(405, { error: 'POSTのみ利用できます。' });
  const svc = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false }, db: { schema: 'app' } });
  const { data: ok, error: authError } = await svc.rpc('verify_amazon_cron_token', { p_token: req.headers.get('x-amazon-cron-token') });
  if (authError || ok !== true) return json(401, { error: '定期処理の認証が必要です。' });
  const body = await req.json().catch(() => null);
  if (!uuid(body?.itemId)) return json(400, { error: '対象商品を指定してください。' });
  const { data: item, error } = await svc.from('items').select('id,sku,asin,sales_channel,status').eq('id', body.itemId).maybeSingle();
  const account = accountForFba(item?.sales_channel ?? null);
  if (error || !item || !account || item.status !== '商品登録前' || !item.sku) return json(200, { result: 'skip' });
  const now = new Date().toISOString();
  try {
    const found = externalFbaListingFound(await getListing(account, item.sku), item as CheckItem);
    // 見つからなければ前の結果（別のSKU・取り下げ前）を消す。
    const { error: saveError } = await svc.from('amazon_external_listing_checks')
      .upsert({ item_id: item.id, sku: item.sku, checked_at: now, found_at: found ? now : null, note: null }, { onConflict: 'item_id' });
    if (saveError) throw new Error('確認結果を保存できません。');
    return json(200, { result: found ? 'found' : 'not-found' });
  } catch (e) {
    const note = (e instanceof Error ? e.message : 'Amazonの出品を確認できませんでした。').slice(0, 300);
    // 失敗したときは「見つかった」を付け足さない。同じSKUの行だけ1回の更新で書き換え、無ければ found_at なしで作る。
    const { data: kept } = await svc.from('amazon_external_listing_checks').update({ checked_at: now, note }).eq('item_id', item.id).eq('sku', item.sku).select('item_id');
    if (!kept?.length) await svc.from('amazon_external_listing_checks').upsert({ item_id: item.id, sku: item.sku, checked_at: now, found_at: null, note }, { onConflict: 'item_id' });
    return json(200, { result: 'error', note });
  }
});
