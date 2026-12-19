import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.45.4';
import { amazonAccounts, amazonCredentials, type AmazonAccountId } from '../_shared/amazonAccounts.ts';
import { amazonMarketPrice, keepaMarketPrice, type KeepaOffer } from '../price-patrol/logic.ts';
import { categoryOf, packageOf } from '../amazon-category-refresh/index.ts';

const marketplace = 'A1VC38T7YXB528';
const endpoint = 'https://sellingpartnerapi-fe.amazon.com';
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};
type Listing = { sku: string; sales_channel: string; account_id: AmazonAccountId; item_id: string };
type Inventory = { id: string; sales_channel: string };
type FeeResponse = { payload?: { FeesEstimateResult?: {
  Status?: string;
  FeesEstimate?: { TotalFeesEstimate?: { Amount?: number; CurrencyCode?: string } };
} } };

function respond(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers });
}

export function pickFulfillment(items: Inventory[], listings: Listing[]) {
  const methods = new Set(items.map(item => item.sales_channel.startsWith('FBA') ? 'fba' : 'mfn'));
  const fba = methods.size !== 1 || methods.has('fba');
  const known = listings.find(listing => items.some(item =>
    item.id === listing.item_id && item.sales_channel === listing.sales_channel
    && listing.sales_channel.startsWith(fba ? 'FBA' : '自己発送')));
  const channel = known?.sales_channel ?? items.find(item => item.sales_channel.startsWith(fba ? 'FBA' : '自己発送'))?.sales_channel;
  const preferred = known?.account_id ?? (channel?.endsWith('1') ? 'amazon-1' : 'amazon-2');
  return { fba, sku: known?.sku, preferred } as const;
}

export function estimatePayout(price: number, body: FeeResponse): number | null {
  const result = body?.payload?.FeesEstimateResult;
  const fee = result?.FeesEstimate?.TotalFeesEstimate;
  if (result?.Status !== 'Success' || fee?.CurrencyCode !== 'JPY' || typeof fee.Amount !== 'number'
    || !Number.isFinite(fee.Amount) || fee.Amount < 0) return null;
  return Math.max(0, Math.floor(price - fee.Amount - 500));
}

type Restriction = { reasons?: { message?: string; reasonCode?: string; links?: { resource?: string }[] }[] };
export type Eligibility = { ok: boolean; reason: string | null; link?: string | null };

/**
 * 出品可否（2026-11-30 ユーザー指定の表記）：制限なし → 出品○。制限あり → 出品× と短い理由
 * （ブランド申請／カテゴリー申請／申請が必要／中古不可／ASINなし／出品不可）。
 */
export function listingEligibility(restrictions: Restriction[] | undefined): Eligibility {
  const reasons = (restrictions ?? []).flatMap(row => row.reasons ?? []);
  if (!reasons.length) return { ok: true, reason: null };
  const codes = reasons.map(reason => reason.reasonCode ?? '');
  const text = reasons.map(reason => reason.message ?? '').join(' ');
  if (codes.includes('ASIN_NOT_FOUND')) return { ok: false, reason: 'ASINなし' };
  if (codes.includes('APPROVAL_REQUIRED')) {
    if (/ブランド|brand/i.test(text)) return { ok: false, reason: 'ブランド申請' };
    if (/カテゴリ|category/i.test(text)) return { ok: false, reason: 'カテゴリー申請' };
    return { ok: false, reason: '申請が必要' };
  }
  if (/中古|コンディション|condition|used/i.test(text)) return { ok: false, reason: '中古不可' };
  return { ok: false, reason: '出品不可' };
}

type Offer = { SubCondition?: string; IsFulfilledByAmazon?: boolean; ListingPrice?: { Amount?: number }; Shipping?: { Amount?: number } };

/** 相場（実績あり）：今出ている中古・非常に良い・FBAの出品（本体＋送料）の最安値。価格巡回と同じ決まり（price-patrol/logic.ts をそのまま使う）。 */
export function usedMarket(offers: Offer[] | undefined): { price: number | null; count: number } {
  const { price, count } = amazonMarketPrice(offers ?? []);
  return { price, count };
}

async function getToken(account: AmazonAccountId) {
  const credentials = amazonCredentials(account);
  const response = await fetch('https://api.amazon.com/auth/o2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      refresh_token: credentials.refreshToken,
    }),
    signal: AbortSignal.timeout(7000),
  });
  if (!response.ok) return null;
  const data = await response.json();
  return typeof data?.access_token === 'string' ? data.access_token as string : null;
}

async function quote(token: string, asin: string, sku: string | undefined, price: number, fba: boolean) {
  const target = sku ? 'listings/' + encodeURIComponent(sku) : 'items/' + asin;
  const response = await fetch(endpoint + '/products/fees/v0/' + target + '/feesEstimate', {
    method: 'POST',
    headers: {
      'x-amz-access-token': token,
      'x-amz-date': new Date().toISOString().replace(/[:-]|\.\d{3}/g, ''),
      'User-Agent': 'BussanCatalog/1.0 (Language=TypeScript; Platform=Supabase)',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ FeesEstimateRequest: {
      MarketplaceId: marketplace,
      IsAmazonFulfilled: fba,
      PriceToEstimateFees: { ListingPrice: { CurrencyCode: 'JPY', Amount: price } },
      Identifier: asin,
    } }),
    signal: AbortSignal.timeout(8500),
  });
  return response.ok ? estimatePayout(price, await response.json()) : null;
}

// deno-lint-ignore no-explicit-any
type Service = SupabaseClient<any, 'app', any>;
type Tokens = Map<AmazonAccountId, Promise<string | null>>;

/** 429（呼び出しが多すぎる）は少し待って2回までやり直す（中古の出品は0.5回/秒しか呼べない）。 */
async function spGet(token: string, url: string) {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(url, { headers: spHeaders(token), signal: AbortSignal.timeout(8000) });
    if (response.status !== 429 || attempt >= 2) return response;
    await response.body?.cancel();
    await new Promise(resolve => setTimeout(resolve, 2100));
  }
}

function spHeaders(token: string) {
  return {
    'x-amz-access-token': token,
    'x-amz-date': new Date().toISOString().replace(/[:-]|\.\d{3}/g, ''),
    'User-Agent': 'BussanCatalog/1.0 (Language=TypeScript; Platform=Supabase)',
  };
}

// 取れなかったときの理由（HTTPの番号とAmazonのエラーコードだけ。認証情報は入れない）。
type Trace = string[];
async function failure(trace: Trace, label: string, response: Response) {
  const body = await response.json().catch(() => null);
  const code = body?.errors?.[0]?.code ?? '';
  trace.push(label + ' ' + response.status + (code ? ' ' + code : ''));
}

async function eligibilityFor(token: string, asin: string, sellerId: string, trace: Trace, label: string): Promise<Eligibility | null> {
  const query = new URLSearchParams({ asin, sellerId, marketplaceIds: marketplace, conditionType: 'used_very_good', reasonLocale: 'ja_JP' });
  const response = await spGet(token, endpoint + '/listings/2021-08-01/restrictions?' + query);
  if (!response.ok) { await failure(trace, label + ' 出品可否', response); return null; }
  const body = await response.json().catch(() => null);
  if (!Array.isArray(body?.restrictions)) { trace.push(label + ' 出品可否 形式違い'); return null; }
  return { ...listingEligibility(body.restrictions), link: approvalLink(body.restrictions) };
}

/** 申請が要るときにAmazonのAPIが返す申請ページのURL（sellercentral.amazon.co.jp のものだけ使う）。 */
export function approvalLink(restrictions: Restriction[] | undefined): string | null {
  for (const row of restrictions ?? []) for (const reason of row.reasons ?? []) for (const link of reason.links ?? []) {
    try {
      const url = new URL(link.resource ?? '');
      if (url.protocol === 'https:' && url.hostname === 'sellercentral.amazon.co.jp') return url.href;
    } catch { /* 使えないURLは飛ばす */ }
  }
  return null;
}

async function marketFor(token: string, asin: string, trace: Trace, label: string) {
  const query = new URLSearchParams({ MarketplaceId: marketplace, ItemCondition: 'Used', CustomerType: 'Consumer' });
  const response = await spGet(token, endpoint + '/products/pricing/v0/items/' + asin + '/offers?' + query);
  if (!response.ok) { await failure(trace, label + ' 中古の出品', response); return null; }
  const body = await response.json().catch(() => null);
  if (!Array.isArray(body?.payload?.Offers)) { trace.push(label + ' 中古の出品 形式違い'); return null; }
  return usedMarket(body.payload.Offers);
}

/** Amazonの商品ページ用（2026-11-30）：Amazon1・2の出品可否、相場、相場での振込想定。どれかが取れなくても他は返す。 */
/** 相場（実績無し）：価格巡回と同じKeepaのオファー（直近5件の中央値）。トークンが足りなければ取らない。 */
const KEEPA_COST = 14;
async function keepaMarketFor(service: Service, asin: string, trace: Trace) {
  const { data: key } = await service.rpc('price_patrol_keepa_key');
  if (typeof key !== 'string' || !key) { trace.push('Keepa キーなし'); return null; }
  const token = await fetch('https://api.keepa.com/token?' + new URLSearchParams({ key }), { signal: AbortSignal.timeout(8000) })
    .then(r => r.json()).catch(() => null);
  if (typeof token?.tokensLeft === 'number' && token.tokensLeft < KEEPA_COST) { trace.push('Keepa トークン待ち'); return null; }
  const params = new URLSearchParams({ key, domain: '5', asin, offers: '20', 'only-live-offers': '0', history: '0' });
  const response = await fetch('https://api.keepa.com/product?' + params, { signal: AbortSignal.timeout(30000) }).catch(() => null);
  const body = await response?.json().catch(() => null);
  if (!response?.ok || !Array.isArray(body?.products)) { trace.push('Keepa 取得失敗 ' + (response?.status ?? '')); return null; }
  const { price, prices } = keepaMarketPrice((body.products[0]?.offers ?? []) as KeepaOffer[], Date.now());
  return { price, count: prices.length };
}

/**
 * 2026-12-07 ユーザー指示：拡張機能のジャンルをAmazonのAPIで決める。カタログ（SP-API）のカテゴリを読み、
 * 一番上の名前（root、例：ドラッグストア）と道筋（path）を返す。月1回の取り直し（amazon-category-refresh）と同じ読み方。
 */
export function insightCategory(item: Record<string, unknown> | null) {
  const category = item ? categoryOf(item) : null;
  if (!category) return null;
  // 2026-12-07（Codex指摘）：階層が取れず一番細かい名前だけ（summaries の browseClassification）のときは、
  // 一番上の名前が分からないので root は null（ジャンルを決めない）。
  const names = category.path.split(' > ');
  return { id: category.id, name: category.name, path: category.path, root: names.length > 1 ? names[0] : null };
}

/**
 * 2026-12-07 ユーザー指示（石嶋さんのメモ）：Amazonのカタログ（SP-API）の付属品を読む。
 * 「付属コンポーネント」（included_components）と、特徴（bullet_point）・商品説明（product_description）の
 * 「付属品」「同梱物」などの見出しの後ろの中身。見出しは付けず付属品だけを書く（2026-12-07 ユーザー指示「付属品の文言はいらない」）。
 * 見出しのない「〇〇付属」「〇〇同梱」も拾う（案A＋）。Amazonの登録はそのまま使い、こちらで決めつけて外さない
 * （2026-12-07 ユーザー指示：イヤホンでもヘッドバンドを外さない。誤りは石嶋さんが手で直す）。
 * 重なりは1つにして、1行ずつ・500文字まで。無ければ null。
 */
const ACCESSORY_HEAD = '(?:付属品|付属物|同梱物|同梱品|内容物|セット内容|梱包内容|パッケージ内容|同梱内容|付属)';
const ACCESSORY_HEADING = new RegExp('(?:^|[【■◆●\\s])' + ACCESSORY_HEAD + '(?:\\s*】\\s*[:：]?|\\s*[:：])\\s*');
// 先頭の見出しは【付属品】か「付属品：」の形だけ取る（「付属のケーブル」の「付属」は取らない）。
const LEADING_HEAD = new RegExp('^(?:【\\s*' + ACCESSORY_HEAD + '\\s*】\\s*[:：]?|' + ACCESSORY_HEAD + '\\s*[:：])\\s*');
/** 「、」「,」で分ける（かっこの中は分けない）。 */
function splitItems(value: string): string[] {
  const parts: string[] = [];
  let depth = 0, current = '';
  for (const ch of value) {
    if ('（(［[【'.includes(ch)) depth += 1;
    if ('）)］]】'.includes(ch)) depth = Math.max(0, depth - 1);
    if (depth === 0 && '、,，'.includes(ch)) { parts.push(current); current = ''; continue; }
    current += ch;
  }
  parts.push(current);
  return parts.map(part => part.trim()).filter(Boolean);
}
/**
 * 見出しのない文の「〇〇付属」「〇〇同梱」から〇〇を取る（2026-12-07 ユーザー指示 案A＋）。
 * 文の意味は分からないので、「付属」「同梱」のすぐ前の、カタカナ・漢字・英数字の続きだけを品物の名前とする
 * （例：「たたんで収納できるハードケース付属」→ ハードケース）。「付き」は「機能付き」を拾うので探さない。
 * 「付属」「同梱」の後ろが文の切れ目（終わり・句読点・空白・かっこ閉じ）か「して」「されて」「で」「と」「も」のときだけ取る。
 * 「付属品」「付属の」「標準付属バッテリー」のように後ろへ続く形は、前の言葉が品物の名前ではないので取らない（Codex指摘）。
 * 英数字どうしの間の半角空白は名前の中として続ける（「USB Type-Cケーブル付属」→ USB Type-Cケーブル。Codex指摘）。
 * ひらがなだけの品物の名前は拾えない（その時は担当者が手で書く）。
 */
export function accessoryPhrases(text: string): string[] {
  const found: string[] = [];
  const pattern = /((?:[ァ-ヶーｦ-ﾟ一-龯々A-Za-z0-9Ａ-Ｚａ-ｚ０-９×＋+\-.()（）]|(?<=[A-Za-z0-9]) (?=[A-Za-z0-9])){2,40})(?:が|を)?(?:付属|同梱)(?=$|[\s。、,，.．!！?？)）」』】/／・]|し|さ|で|と|も)/g;
  for (const match of text.normalize('NFC').matchAll(pattern)) {
    const name = match[1].replace(/^[()（）\-.+＋×]+|[(（\-.+＋×]+$/g, '').trim();
    // 数字・記号だけ（例：「2」）や、片方だけのかっこは使わない。
    if (!/[ァ-ヶ一-龯A-Za-zＡ-Ｚａ-ｚ]/.test(name)) continue;
    if ((name.match(/[(（]/g)?.length ?? 0) !== (name.match(/[)）]/g)?.length ?? 0)) continue;
    if (!found.includes(name)) found.push(name);
  }
  return found;
}

export function accessoriesOf(item: Record<string, unknown> | null): string | null {
  const attributes = (item?.attributes ?? {}) as Record<string, { value?: unknown; marketplace_id?: string }[] | undefined>;
  const values = (name: string) => (Array.isArray(attributes[name]) ? attributes[name]! : [])
    .filter(entry => !entry?.marketplace_id || entry.marketplace_id === marketplace)
    .map(entry => String(entry?.value ?? '').replace(/<[^>]*>/g, ' ').replace(/[ \t　]+/g, ' ').trim()).filter(Boolean);
  const clean = (part: string) => {
    let text = part.trim();
    for (let i = 0; i < 5 && LEADING_HEAD.test(text); i += 1) text = text.replace(LEADING_HEAD, '');
    // 「イヤホン付属」の末尾の「付属」も取る。
    return text.trim().replace(/^(.+?)\s*(?:付属|同梱)$/, '$1');
  };
  const lines: string[] = [];
  const components = values('included_components').flatMap(splitItems).map(clean).filter(Boolean);
  if (components.length) lines.push(components.join('、'));
  for (const text of [...values('bullet_point'), ...values('product_description')]) {
    const match = ACCESSORY_HEADING.exec(text);
    if (match) {
      // 見出しの後ろから、次の見出し（【■◆●）か200文字まで。
      const rest = text.slice(match.index + match[0].length);
      const end = rest.search(/【|■|◆|●/);
      const kept = splitItems(clean(rest.slice(0, end < 0 ? 200 : Math.min(end, 200)))).join('、');
      if (kept) lines.push(kept);
      continue;
    }
    // 2026-12-07 ユーザー指示（案A＋）：見出しのない「ハードケース付属」「イヤーピース同梱」も拾う。
    const phrases = accessoryPhrases(text);
    if (phrases.length) lines.push(phrases.join('、'));
  }
  const seen = new Set<string>();
  const unique = lines.map(line => line.replace(/\s*\n\s*/g, ' ').trim()).filter(line => {
    const key = line.normalize('NFKC').replace(/\s+/g, '');
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!unique.length) return null;
  const text = unique.join('\n');
  return text.length > 500 ? text.slice(0, 499) + '…' : text;
}

async function categoryFor(token: string, asin: string, trace: Trace) {
  const query = new URLSearchParams({ marketplaceIds: marketplace, includedData: 'attributes,classifications,summaries,dimensions' });
  const response = await spGet(token, endpoint + '/catalog/2022-04-01/items/' + encodeURIComponent(asin) + '?' + query);
  if (!response.ok) { await failure(trace, 'カテゴリ', response); return null; }
  const item = await response.json().catch(() => null);
  return { category: insightCategory(item), accessories: accessoriesOf(item), packageSize: item ? packageOf(item) : null };
}

async function pageInsight(service: Service, asin: string) {
  const tokens: Tokens = new Map();
  const accounts = amazonAccounts().filter(account => account.configured);
  const tokenOf = (id: AmazonAccountId) => {
    if (!tokens.has(id)) tokens.set(id, getToken(id).catch(() => null));
    return tokens.get(id)!;
  };
  const trace: Trace = [];
  for (const account of amazonAccounts()) if (!account.configured) trace.push(account.label + ' 未設定');
  const eligibility: Record<string, Eligibility | null> = { 'amazon-1': null, 'amazon-2': null };
  let category: ReturnType<typeof insightCategory> = null;
  let accessories: string | null = null;
  // 2026-12-19 ユーザー指示：登録のときにサイズ区分を決めるため、箱の大きさ・重さも返す。
  let packageSize: ReturnType<typeof packageOf> = null;
  // カテゴリはAmazon2（無ければ設定済みの最初のアカウント）で1回だけ読む。取れなくても他は返す。
  const categoryAccount = accounts.find(account => account.id === 'amazon-2') ?? accounts[0];
  const categoryTask = (async () => {
    if (!categoryAccount) return;
    try {
      const access = await tokenOf(categoryAccount.id);
      const found = access ? await categoryFor(access, asin, trace) : null;
      if (found) { category = found.category; accessories = found.accessories; packageSize = found.packageSize; }
    } catch (error) { trace.push('カテゴリ ' + (error instanceof Error ? error.name : '失敗')); }
  })();
  await Promise.all(accounts.map(async account => {
    try {
      const access = await tokenOf(account.id);
      if (access) eligibility[account.id] = await eligibilityFor(access, asin, amazonCredentials(account.id).sellerId, trace, account.label);
      else trace.push(account.label + ' ログイン失敗');
    } catch (error) { trace.push(account.label + ' 出品可否 ' + (error instanceof Error ? error.name : '失敗')); }
  }));
  // 価格巡回と同じ：商品リストで実績ありならAmazonの最安値、実績無し（未登録を含む）ならKeepaの中央値。
  const { data: listed } = await service.from('products').select('has_sold_before').eq('asin', asin).eq('is_active', true).limit(20);
  const marketSource: 'amazon' | 'keepa' = (listed ?? []).some((row: { has_sold_before: boolean | null }) => row.has_sold_before === true) ? 'amazon' : 'keepa';
  let market: { price: number | null; count: number } | null = null;
  if (marketSource === 'keepa') {
    try { market = await keepaMarketFor(service, asin, trace); } catch { trace.push('Keepa 取得失敗'); }
  } else for (const account of [...accounts].sort((a, b) => Number(b.id === 'amazon-2') - Number(a.id === 'amazon-2'))) {
    try {
      const access = await tokenOf(account.id);
      if (access) market = await marketFor(access, asin, trace, account.label);
    } catch (error) { market = null; trace.push(account.label + ' 中古の出品 ' + (error instanceof Error ? error.name : '失敗')); }
    if (market) break;
  }
  let payout: number | null = null;
  if (market?.price) {
    try { payout = await estimateFor(service, asin, market.price, tokens); } catch { payout = null; }
  }
  await categoryTask;
  return { eligibility, market: market?.price ?? null, marketCount: market?.count ?? 0, marketSource, payout, category, accessories, packageSize, trace };
}

/** 出品可否だけ（Amazon1・2）。どちらかが取れなくても、取れた方は返す。 */
// 2026-12-09 ユーザー質問「なぜブランド申請なのか」：一括確認では、Amazonが返した理由の原文（コード・文）も返す。
async function restrictionDetail(token: string, asin: string, sellerId: string) {
  const query = new URLSearchParams({ asin, sellerId, marketplaceIds: marketplace, conditionType: 'used_very_good', reasonLocale: 'ja_JP' });
  const response = await spGet(token, endpoint + '/listings/2021-08-01/restrictions?' + query);
  if (!response.ok) return null;
  const body = await response.json().catch(() => null);
  return (Array.isArray(body?.restrictions) ? body.restrictions as (Restriction & { conditionType?: string })[] : [])
    .flatMap(row => (row.reasons ?? []).map(reason => ({ condition: row.conditionType ?? null, code: reason.reasonCode ?? null, message: reason.message ?? null })));
}

async function eligibilityOnly(asin: string, detail = false) {
  const trace: Trace = [];
  const eligibility: Record<string, Eligibility | null> = { 'amazon-1': null, 'amazon-2': null };
  const details: Record<string, unknown> = {};
  for (const account of amazonAccounts()) if (!account.configured) trace.push(account.label + ' 未設定');
  await Promise.all(amazonAccounts().filter(account => account.configured).map(async account => {
    try {
      const access = await getToken(account.id).catch(() => null);
      if (access) {
        eligibility[account.id] = await eligibilityFor(access, asin, amazonCredentials(account.id).sellerId, trace, account.label);
        if (detail && eligibility[account.id]?.ok === false) details[account.id] = await restrictionDetail(access, asin, amazonCredentials(account.id).sellerId);
      } else trace.push(account.label + ' ログイン失敗');
    } catch (error) { trace.push(account.label + ' 出品可否 ' + (error instanceof Error ? error.name : '失敗')); }
  }));
  return detail ? { eligibility, details, trace } : { eligibility, trace };
}

/**
 * 2026-12-09 ユーザー指示：Sony・Sharp・Panasonic・東芝の商品を1週間に1回、Amazon2で出品できるか確かめ、
 * 出品できない商品は「通知なし」にする（DBの save_amazon_eligibility が付ける。出品できても外さない）。
 * Amazon1は出品可否のAPIの権限が無い（403）ので使わない。返事が無ければ変えずに1日後にもう一度。
 */
async function weeklyEligibility(service: Service, limit: number) {
  const { data, error } = await service.rpc('amazon_eligibility_targets', { p_limit: limit });
  if (error) throw new LookupError('確かめる商品を読み込めませんでした。');
  const result = { checked: 0, ok: 0, ng: 0, failed: 0, muted: 0, deferred: 0 };
  const targets = (data ?? []) as { asin: string }[];
  if (!targets.length) return result;
  const account = amazonAccounts().find(row => row.id === 'amazon-2' && row.configured);
  const access = account ? await getToken('amazon-2').catch(() => null) : null;
  if (!access) throw new LookupError('Amazon2にログインできませんでした。');
  const sellerId = amazonCredentials('amazon-2').sellerId;
  const started = Date.now();
  for (const { asin } of targets) {
    if (Date.now() - started > 80_000) { result.deferred += 1; continue; }
    if (result.checked) await new Promise(resolve => setTimeout(resolve, 300));
    result.checked += 1;
    let found: Eligibility | null = null;
    try { found = await eligibilityFor(access, asin, sellerId, [], 'Amazon2'); } catch { found = null; }
    if (!found) result.failed += 1; else if (found.ok) result.ok += 1; else result.ng += 1;
    const { data: muted } = await service.rpc('save_amazon_eligibility', { p_asin: asin, p_ok: found ? found.ok : null, p_reason: found?.reason ?? null });
    if (typeof muted === 'number') result.muted += muted;
  }
  return result;
}

class LookupError extends Error {}

/** 登録時と同じ見積もり（在庫の出品方法・確認済みSKU・停止中のアカウントを考える）。見積もりが無ければ null。 */
async function estimateFor(service: Service, asin: string, price: number, tokens: Tokens): Promise<number | null> {
  const [inventory, submissions, accountState] = await Promise.all([
    service.from('items').select('id,sales_channel').eq('asin', asin)
      .in('sales_channel', ['FBA','FBA1','FBA2','自己発送','自己発送1','自己発送2'])
      .in('status', ['出品中','取引中']).is('sold_on', null).limit(100),
    service.from('amazon_listing_submissions').select('item_id,sku,sales_channel,account_id')
      .eq('asin', asin).eq('state', 'verified').order('verified_at', { ascending: false }).limit(30),
    service.from('amazon_seller_inventory_sync').select('account_id,account_suspended'),
  ]);
  if (inventory.error || submissions.error || accountState.error) throw new LookupError('Amazon出品情報を確認できませんでした。');
  const { fba, sku, preferred } = pickFulfillment((inventory.data ?? []) as Inventory[], (submissions.data ?? []) as Listing[]);
  const suspended = new Set((accountState.data ?? []).filter(row => row.account_suspended).map(row => row.account_id));
  const accounts = amazonAccounts().filter(account => account.configured && !suspended.has(account.id))
    .sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred));
  for (const account of accounts) {
    try {
      if (!tokens.has(account.id)) tokens.set(account.id, getToken(account.id).catch(() => null));
      const access = await tokens.get(account.id)!;
      if (!access) continue;
      const knownSku = account.id === preferred ? sku : undefined;
      const payout = knownSku ? await quote(access, asin, knownSku, price, fba) : null;
      const amount = payout ?? await quote(access, asin, undefined, price, fba);
      if (amount !== null) return amount;
    } catch {
      // An unavailable account must not prevent an ASIN estimate on the other account.
    }
  }
  return null;
}

/**
 * 管理アプリ・拡張機能と同じ決まり：仕入れ目標金額 ＝ 振込想定金額 － 販売想定金額 × 利益率%。
 * 利益率は販売価格（販売想定金額）に対する割合（2026-11-29 ユーザー指定）。
 * 利益率が入っていればそれ、空欄なら 23%（振込1万円以下）／20%（5万円以下）／5万円超は低回転20%・それ以外17%
 * （5万円超の低回転は 2026-12-04 ユーザー指定。DB の app.rule_profit_rate と同じ）。
 */
export function targetCostFor(price: number, payout: number, profitRate: number | null, turnover: string | null = null): number {
  const rate = profitRate ?? (payout <= 10000 ? 23 : payout <= 50000 ? 20 : turnover === '低' ? 20 : 17);
  return Math.max(0, payout - Math.round(price * rate / 100));
}

type CheckRow = {
  kind: 'product' | 'option'; id: string; asin: string; list_price: number;
  payout_estimate: number | null; target_cost: number | null; target_profit_rate: number | null;
  /** 回転（通りは空欄なら商品の回転）。古いDB関数では来ないので省略可。 */
  turnover?: string | null;
};

/**
 * 毎日の照合（2026-11-26 ユーザー指定）：振込想定金額がAPIの値とずれていれば直す。
 * 仕入れ目標金額は、今の値が決まり（利益率）どおり（1円の端数差まで）なら新しい振込から計算し直し、
 * 手で入れた値（決まりと2円以上違う）ならそのまま残す。
 */
export function payoutCorrection(row: Pick<CheckRow, 'list_price' | 'payout_estimate' | 'target_cost' | 'target_profit_rate' | 'turnover'>, payout: number) {
  if (row.payout_estimate === payout) return null;
  const ruleTarget = row.payout_estimate === null ? null : targetCostFor(row.list_price, row.payout_estimate, row.target_profit_rate, row.turnover ?? null);
  const manual = row.target_cost !== null && ruleTarget !== null && Math.abs(row.target_cost - ruleTarget) > 1;
  return {
    payout_estimate: payout,
    target_cost: manual ? row.target_cost : targetCostFor(row.list_price, payout, row.target_profit_rate, row.turnover ?? null),
    manual_target_kept: manual,
  };
}

async function dailyCheck(service: Service, limit: number) {
  const { data, error } = await service.rpc('products_due_payout_check', { p_limit: limit });
  if (error) throw new LookupError('照合する商品を読み込めませんでした。');
  const tokens: Tokens = new Map();
  const started = Date.now();
  const result = { checked: 0, changed: 0, failed: 0 };
  for (const row of (data ?? []) as CheckRow[]) {
    if (Date.now() - started > 80_000) break;
    if (result.checked) await new Promise(resolve => setTimeout(resolve, 1100));
    result.checked += 1;
    let payout: number | null = null;
    try { payout = await estimateFor(service, row.asin, row.list_price, tokens); } catch { payout = null; }
    if (payout === null || payout > row.list_price) {
      result.failed += 1;
      await service.rpc('record_payout_check', { p_kind: row.kind, p_id: row.id, p_error: 'Amazonの手数料見積もりが返りませんでした' });
      continue;
    }
    const fix = payoutCorrection(row, payout);
    if (fix) {
      const { data: saved } = await service.rpc('apply_payout_correction', {
        p_kind: row.kind, p_id: row.id, p_list_price: row.list_price, p_old_payout: row.payout_estimate,
        p_old_target: row.target_cost, p_payout: fix.payout_estimate, p_target: fix.target_cost,
      });
      if (saved === true) result.changed += 1;
    }
    await service.rpc('record_payout_check', { p_kind: row.kind, p_id: row.id, p_error: null });
  }
  return result;
}

export async function handler(req: Request): Promise<Response> {
  if (req.method === 'POST' && req.headers.has('x-amazon-cron-token')) return cronHandler(req);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (req.method !== 'POST') return respond(405, { error: 'POSTを使用してください。' });
  const authorization = req.headers.get('authorization') ?? '';
  const token = /^Bearer\s+(\S+)$/i.exec(authorization)?.[1];
  if (!token) return respond(401, { error: '管理アプリにログインしてください。' });
  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const auth = { persistSession: false, autoRefreshToken: false };
    const caller = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
      auth, db: { schema: 'app' }, global: { headers: { Authorization: authorization } },
    });
    const { data: user, error: loginError } = await caller.auth.getUser(token);
    if (loginError || !user.user) return respond(401, { error: '管理アプリにログインしてください。' });
    const { data: role, error: roleError } = await caller.rpc('current_role');
    if (roleError || !['admin', 'purchaser'].includes(role)) {
      return respond(403, { error: '商品リストを登録できるアカウントでログインしてください。' });
    }

    const input = await req.json().catch(() => null);
    const { asin, price } = input ?? {};
    // 2026-12-09 ユーザー指示：メーカーごとに「Amazonに出品できない商品」を一括で確かめる。
    // 出品可否（Amazon1・2）だけを返し、Keepa・相場・見積もりは使わない（Keepaのトークンを減らさない）。
    if (input?.eligibilityOnly === true) {
      if (typeof asin !== 'string' || !/^[A-Z0-9]{10}$/.test(asin)) return respond(400, { error: 'ASINを確認してください。' });
      return respond(200, await eligibilityOnly(asin, input?.detail === true));
    }
    if (input?.insight === true) {
      if (typeof asin !== 'string' || !/^[A-Z0-9]{10}$/.test(asin)) return respond(400, { error: 'ASINを確認してください。' });
      const service = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth, db: { schema: 'app' } });
      return respond(200, await pageInsight(service, asin));
    }
    if (typeof asin !== 'string' || !/^[A-Z0-9]{10}$/.test(asin) || !Number.isSafeInteger(price)
      || price < 1 || price > 2147483647) {
      return respond(400, { error: 'ASINと販売想定金額を確認してください。' });
    }
    const service = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth, db: { schema: 'app' } });
    const amount = await estimateFor(service, asin, price, new Map());
    if (amount !== null) return respond(200, { payout: amount });
    return respond(502, { error: 'Amazonの手数料見積もりを取得できませんでした。時間をおいて登録してください。' });
  } catch (e) {
    return respond(503, { error: e instanceof LookupError ? e.message : 'Amazonの手数料見積もりを確認できませんでした。' });
  }
}

async function cronHandler(req: Request): Promise<Response> {
  const token = req.headers.get('x-amazon-cron-token') ?? '';
  if (!/^[0-9a-f]{64}$/.test(token)) return respond(401, { error: '定期更新の認証が必要です' });
  const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false }, db: { schema: 'app' },
  });
  const { data: verified, error } = await service.rpc('verify_amazon_cron_token', { p_token: token });
  if (error || verified !== true) return respond(401, { error: '定期更新の認証に失敗しました' });
  const input = await req.json().catch(() => ({}));
  const limit = Number.isSafeInteger(input?.limit) && input.limit > 0 && input.limit <= 60 ? input.limit : 25;
  try {
    if (input?.mode === 'eligibility') return respond(200, await weeklyEligibility(service, limit));
    return respond(200, await dailyCheck(service, limit));
  } catch (e) {
    return respond(503, { error: e instanceof Error ? e.message : '照合できませんでした' });
  }
}

if (import.meta.main) Deno.serve(handler);
