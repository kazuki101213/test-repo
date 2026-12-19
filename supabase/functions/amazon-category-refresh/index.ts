// 2026-12-06 ユーザー指示：商品ごとのAmazonのカテゴリを週に1回取り直す（メルカリのカテゴリとの紐付けに使う）。
// 商品を足したとき・登録前の画面で区分を調べるとき（DBから）と、夜中の3時台（pg_cron）に呼ばれ、DBが渡した商品を最大40件だけ、Amazonのカタログ（SP-API）で読む。
// 2026-12-18 ユーザー指示：箱の大きさ・重さ（梱包の3辺と重量）も読み、Amazonのサイズ区分（小型・標準・大型・特大型）を決める。
// 2026-12-19 ユーザー指示：出品のときに電池の数・重量の入力が要るかも確かめる。
// 読むのはカタログの公開情報（カテゴリ・寸法・電池）だけ。出品・価格は変えない。Amazon2（大口・稼働中）の認証を使う。
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { amazonCredentials } from '../_shared/amazonAccounts.ts';

const marketplace = 'A1VC38T7YXB528';
const endpoint = 'https://sellingpartnerapi-fe.amazon.com';
const BATCH = 40;
const DEADLINE_MS = 90_000;  // cron の待ち（120秒）より前に必ず終える。残りは次の回（10分後）へ
const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

type Node = { displayName?: string; classificationId?: string; parent?: Node };
// カタログの classifications の一番細かいカテゴリと、そこから上の道筋（例：家電＆カメラ > テレビ・レコーダー > ブルーレイレコーダー）
export function categoryOf(item: Record<string, unknown>): { id: string; name: string; path: string } | null {
  const groups = (item.classifications as { marketplaceId?: string; classifications?: Node[] }[] | undefined) ?? [];
  const node = groups.find(g => g.marketplaceId === marketplace)?.classifications?.[0];
  if (node?.classificationId && node.displayName) {
    const names: string[] = [];
    for (let n: Node | undefined = node, i = 0; n && i < 50; n = n.parent, i++) if (n.displayName) names.unshift(n.displayName);
    return { id: String(node.classificationId), name: node.displayName, path: names.join(' > ') };
  }
  const summary = ((item.summaries as { marketplaceId?: string; browseClassification?: Node }[] | undefined) ?? [])
    .find(s => s.marketplaceId === marketplace)?.browseClassification;
  if (summary?.classificationId && summary.displayName) return { id: String(summary.classificationId), name: summary.displayName, path: summary.displayName };
  return null;
}

type Measure = { value?: number; unit?: string };
const toMm = (m?: Measure) => {
  if (!m || typeof m.value !== 'number' || !(m.value > 0)) return null;
  const unit = String(m.unit ?? '').toLowerCase();
  const factor = unit.startsWith('inch') ? 25.4 : unit.startsWith('centimet') ? 10 : unit.startsWith('millimet') ? 1 : unit.startsWith('met') ? 1000 : null;
  return factor ? Math.round(m.value * factor) : null;
};
const toG = (m?: Measure) => {
  if (!m || typeof m.value !== 'number' || !(m.value > 0)) return null;
  const unit = String(m.unit ?? '').toLowerCase();
  const factor = unit.startsWith('pound') ? 453.59237 : unit.startsWith('ounce') ? 28.349523 : unit.startsWith('kilogram') ? 1000 : unit.startsWith('gram') ? 1 : null;
  return factor ? Math.round(m.value * factor) : null;
};
// カタログの dimensions から、梱包（package）の3辺（mm）と重さ（g）。どれか欠ければ null。
export function packageOf(item: Record<string, unknown>): { lengthMm: number; widthMm: number; heightMm: number; weightG: number } | null {
  const groups = (item.dimensions as { marketplaceId?: string; package?: Record<string, Measure> }[] | undefined) ?? [];
  const pkg = groups.find(g => g.marketplaceId === marketplace)?.package;
  if (!pkg) return null;
  const lengthMm = toMm(pkg.length), widthMm = toMm(pkg.width), heightMm = toMm(pkg.height), weightG = toG(pkg.weight);
  return lengthMm && widthMm && heightMm && weightG ? { lengthMm, widthMm, heightMm, weightG } : null;
}

<<<<<<< HEAD
// 2026-12-19 ユーザー指示：出品のときに電池の数・重量の入力が要る商品か。
// 実際の出品で確かめた決まり：電池が必須のリチウム電池の商品で、数か重量がカタログに無い（または0）と Amazon が断る（90220）。乾電池の商品は欠けていても通る。
type Attribute = { marketplace_id?: string; value?: unknown; quantity?: number; weight?: { value?: number }[]; cell_composition?: { value?: string }[] };
export function batteryNeeded(item: Record<string, unknown>): boolean | null {
  const attributes = item.attributes as Record<string, Attribute[]> | undefined;
  if (!attributes) return null;
  const japan = (name: string) => (Array.isArray(attributes[name]) ? attributes[name] : []).filter(v => v && (!v.marketplace_id || v.marketplace_id === marketplace));
  const packs = japan('battery');
  const lithium = packs.some(p => p.cell_composition?.some(c => /^lithium/.test(c.value ?? '')));
  if (!lithium || !japan('batteries_required').some(v => v.value === true)) return false;
  return !japan('num_batteries').some(v => (v.quantity ?? 0) > 0) || !packs.some(p => p.weight?.some(w => (w.value ?? 0) > 0));
}

async function amazonToken(): Promise<string | null> {
  const credentials = amazonCredentials('amazon-2');
  const lwa = await fetch('https://api.amazon.com/auth/o2/token', {
    method: 'POST', signal: AbortSignal.timeout(15_000), headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', client_id: credentials.clientId, client_secret: credentials.clientSecret, refresh_token: credentials.refreshToken }),
  }).catch(() => null);
  return lwa?.ok ? (await lwa.json()).access_token : null;
}
const catalogItem = (accessToken: string, asin: string, includedData: string) =>
  fetch(endpoint + '/catalog/2022-04-01/items/' + encodeURIComponent(asin) + '?' + new URLSearchParams({ marketplaceIds: marketplace, includedData }), {
    signal: AbortSignal.timeout(15_000),
    headers: { 'x-amz-access-token': accessToken, 'x-amz-date': new Date().toISOString().replace(/[:-]|\.\d{3}/g, ''), 'User-Agent': 'BussanDelivery/1.0 (Language=TypeScript; Platform=Supabase)' },
  });

// 2026-12-19 ユーザー指示：商品登録の画面（拡張機能）で、その場でサイズ区分を出す。商品リストを登録できる人だけ。DBには書かない。
async function sizeFor(req: Request): Promise<Response> {
  const authorization = req.headers.get('authorization') ?? '';
  const token = /^Bearer\s+(\S+)$/i.exec(authorization)?.[1];
  if (!token) return respond(401, { error: '管理アプリにログインしてください。' });
  const caller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false }, db: { schema: 'app' }, global: { headers: { Authorization: authorization } },
  });
  const { data: user, error } = await caller.auth.getUser(token);
  if (error || !user.user) return respond(401, { error: '管理アプリにログインしてください。' });
  const { data: role, error: roleError } = await caller.rpc('current_role');
  if (roleError || !['admin', 'purchaser'].includes(role)) return respond(403, { error: '商品リストを登録できるアカウントでログインしてください。' });
  const asin = (await req.json().catch(() => null))?.asin;
  if (typeof asin !== 'string' || !/^[A-Z0-9]{10}$/.test(asin)) return respond(400, { error: 'ASINを確認してください。' });
  try {
    const access = await amazonToken();
    const response = access ? await catalogItem(access, asin, 'dimensions') : null;
    if (!response?.ok) return respond(502, { error: 'Amazonから箱の大きさを読めませんでした。' });
    return respond(200, { packageSize: packageOf(await response.json()) });
  } catch {
    return respond(502, { error: 'Amazonから箱の大きさを読めませんでした。' });
  }
}

=======
>>>>>>> origin/main
export async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') return respond(405, { error: 'POSTのみ' });
  const token = req.headers.get('x-amazon-cron-token') ?? '';
  if (!/^[0-9a-f]{64}$/.test(token)) return respond(401, { error: '定期実行の認証が必要です' });
  const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false }, db: { schema: 'app' },
  });
  const { data: verified, error: authError } = await service.rpc('verify_amazon_cron_token', { p_token: token });
  if (authError || verified !== true) return respond(401, { error: '定期実行の認証に失敗しました' });
  const { data: targets, error } = await service.rpc('amazon_category_refresh_targets', { p_limit: BATCH });
  if (error || !Array.isArray(targets)) return respond(503, { error: '対象の商品を読み込めません' });
  if (!targets.length) return respond(200, { checked: 0 });
  const credentials = amazonCredentials('amazon-2');
  const started = Date.now();
  const lwa = await fetch('https://api.amazon.com/auth/o2/token', {
    method: 'POST', signal: AbortSignal.timeout(15_000), headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', client_id: credentials.clientId, client_secret: credentials.clientSecret, refresh_token: credentials.refreshToken }),
  }).catch(() => null);
  if (!lwa || !lwa.ok) return respond(502, { error: 'Amazonの認可を確認してください' });
  const accessToken = (await lwa.json()).access_token;
  let saved = 0, missing = 0, failed = 0, deferred = 0;
  for (const target of targets as { id: string; asin: string }[]) {
    if (Date.now() - started > DEADLINE_MS) { deferred++; continue; }
    const params = new URLSearchParams({ marketplaceIds: marketplace, includedData: 'classifications,summaries,dimensions' });
    let response: Response | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (Date.now() - started > DEADLINE_MS) break;
      try {
<<<<<<< HEAD
        response = await catalogItem(accessToken, target.asin, 'classifications,summaries,dimensions,attributes');
=======
        response = await fetch(endpoint + '/catalog/2022-04-01/items/' + encodeURIComponent(target.asin) + '?' + params, {
          signal: AbortSignal.timeout(15_000),
          headers: { 'x-amz-access-token': accessToken, 'x-amz-date': new Date().toISOString().replace(/[:-]|\.\d{3}/g, ''), 'User-Agent': 'BussanDelivery/1.0 (Language=TypeScript; Platform=Supabase)' },
        });
>>>>>>> origin/main
      } catch {
        response = null;  // 時間切れ・通信の失敗は、この商品を次の回へ回す
        break;
      }
      if (response.status !== 429) break;
      await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));
    }
    // カタログの読み取りは1秒に2回まで（SP-API）。余裕を見て0.6秒あける。
    await new Promise(r => setTimeout(r, 600));
    if (!response) { deferred++; continue; }
    if (!response.ok) {
      failed++;
      // 見つからない（404）・ASINを受け付けない（400）商品も取り直し済みにして、毎回同じ商品で止まらないようにする（カテゴリは前のまま）。
      if (response.status === 404 || response.status === 400) {
        await service.rpc('save_amazon_category', { p_product: target.id, p_category_id: null, p_category_name: null, p_category_path: null });
        await service.rpc('save_amazon_package', { p_product: target.id, p_length_mm: null, p_width_mm: null, p_height_mm: null, p_weight_g: null });
        await service.rpc('save_amazon_battery', { p_product: target.id, p_needed: null });
      }
      continue;
    }
    const item = await response.json();
    const category = categoryOf(item);
    const pkg = packageOf(item);
    await service.rpc('save_amazon_package', {
      p_product: target.id, p_length_mm: pkg?.lengthMm ?? null, p_width_mm: pkg?.widthMm ?? null, p_height_mm: pkg?.heightMm ?? null, p_weight_g: pkg?.weightG ?? null,
    });
    await service.rpc('save_amazon_battery', { p_product: target.id, p_needed: batteryNeeded(item) });
    if (!category) missing++;
    const { error: saveError } = await service.rpc('save_amazon_category', {
      p_product: target.id, p_category_id: category?.id ?? null, p_category_name: category?.name ?? null, p_category_path: category?.path ?? null,
    });
    if (!saveError) saved++;
  }
  return respond(200, { checked: targets.length, saved, missing, failed, deferred });
}

if (import.meta.main) Deno.serve(handler);
