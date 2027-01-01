/**
 * 2027-01-01 ユーザー指示「Amazonで補う」：メーカー公式に付属品が載っていない商品を、Amazonの商品ページで調べる。
 * 商品ページに出ている中身（付属コンポーネント・特徴・商品説明）を、AmazonのカタログAPI（SP-API）からそのまま返すだけ。
 * 読むだけで、DBもAmazonも書き換えない。付属品かどうかの判断と保存（app.product_box_contents）は呼び出す側で行う。
 * 呼べるのは定期実行と同じ鍵（x-amazon-cron-token）を持つDBだけ。
 */
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { amazonCredentials } from '../_shared/amazonAccounts.ts';

const marketplace = 'A1VC38T7YXB528';
const endpoint = 'https://sellingpartnerapi-fe.amazon.com';
const userAgent = 'BussanCatalog/1.0 (Language=TypeScript; Platform=Supabase)';
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

/** 日本の商品ページの文だけを、タグを外して取り出す。 */
export function pageTexts(item: Record<string, unknown> | null) {
  const attributes = (item?.attributes ?? {}) as Record<string, { value?: unknown; marketplace_id?: string }[] | undefined>;
  const texts = (name: string) => (Array.isArray(attributes[name]) ? attributes[name]! : [])
    .filter(entry => !entry?.marketplace_id || entry.marketplace_id === marketplace)
    .map(entry => String(entry?.value ?? '').replace(/<[^>]*>/g, ' ').replace(/[ \t　]+/g, ' ').trim()).filter(Boolean);
  return {
    name: (texts('item_name')[0] ?? null) as string | null,
    components: texts('included_components'),
    bullets: texts('bullet_point'),
    description: texts('product_description'),
  };
}

async function accessToken(): Promise<string | null> {
  const { clientId, clientSecret, refreshToken } = amazonCredentials('amazon-2');
  const response = await fetch('https://api.amazon.com/auth/o2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken }),
    signal: AbortSignal.timeout(7000),
  });
  if (!response.ok) return null;
  const data = await response.json();
  return typeof data?.access_token === 'string' ? data.access_token : null;
}

async function pageOf(token: string, asin: string) {
  const query = new URLSearchParams({ marketplaceIds: marketplace, includedData: 'attributes', locale: 'ja_JP' });
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(endpoint + '/catalog/2022-04-01/items/' + asin + '?' + query, {
      headers: { 'x-amz-access-token': token, 'x-amz-date': new Date().toISOString().replace(/[:-]|\.\d{3}/g, ''), 'User-Agent': userAgent },
      signal: AbortSignal.timeout(8000),
    });
    if (response.ok) return { asin, ...pageTexts(await response.json()) };
    await response.body?.cancel();
    if (response.status !== 429 || attempt >= 2) return { asin, error: response.status };
    await pause(2100);
  }
}

export async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') return respond(405, { error: 'POSTを使用してください。' });
  const cronToken = req.headers.get('x-amazon-cron-token') ?? '';
  if (!/^[0-9a-f]{64}$/.test(cronToken)) return respond(401, { error: '認証が必要です' });
  const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false }, db: { schema: 'app' },
  });
  const { data: verified, error } = await service.rpc('verify_amazon_cron_token', { p_token: cronToken });
  if (error || verified !== true) return respond(401, { error: '認証に失敗しました' });
  const input = await req.json().catch(() => null);
  const asins: unknown = input?.asins;
  if (!Array.isArray(asins) || !asins.length || asins.length > 40 || !asins.every(asin => typeof asin === 'string' && /^[A-Z0-9]{10}$/.test(asin))) {
    return respond(400, { error: 'ASINを1〜40件で指定してください。' });
  }
  try {
    const token = await accessToken();
    if (!token) return respond(502, { error: 'Amazonにログインできませんでした。' });
    const items = [];
    for (const asin of new Set(asins as string[])) {
      if (items.length) await pause(600);
      items.push(await pageOf(token, asin).catch(() => ({ asin, error: 0 })));
    }
    return respond(200, { items });
  } catch {
    return respond(503, { error: 'Amazonの商品情報を読めませんでした。' });
  }
}

if (import.meta.main) Deno.serve(handler);
