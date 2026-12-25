// 商品リストの価格巡回（2026-11-29 ユーザー指定）。pg_cron から5分ごとに呼ばれ、少しずつ進める。
//   2026-12-01 ユーザー指定：全部Keepaで4日に1回。
//   2026-12-19 ユーザー指示：売れた実績で決める。90日以内にAmazonから消えた出品（自社も入れる）が3件以上あるときだけ中央値（logic.ts の keepaSoldPrice）
//   2026-12-25 ユーザー指示：60日以内・売れた値段の上下1件を外した中央値（logic.ts の keepaPatrolPrice。今の最安値とは比べない）。差10%以内なら反映
//   2026-12-25 ユーザー指示：実績のあり・なしとも Prime の出品で見る。FBAだけ・全部の値も detail.compare に記録（比べるだけ）
//   （Amazon SP-APIの最安値で見る amazonRound は、only:'amazon' を付けて手で呼んだときだけ動く）
//   2026-12-19 ユーザー指示：新しい決まりで一回りするまでは10%の制限を外す（印 app.price_patrol_gap_free がある商品だけ。1回確かめたら印が消える）
//   差が10%以内なら（2026-12-01 25%から変更）販売想定金額を書き換え、振込想定金額・仕入れ目標金額も計算し直す。
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.45.4';
import { amazonAccounts, amazonCredentials, type AmazonAccountId } from '../_shared/amazonAccounts.ts';
import { amazonMarketPrice, decide, keepaPatrolPrice, keepaScopeCompare, nextTarget, ownSoldMedian, withOwnSales, MIN_SOLD, OWN_SALE_CHANNELS, type AmazonOffer, type KeepaOffer } from './logic.ts';

const marketplace = 'A1VC38T7YXB528';
const endpoint = 'https://sellingpartnerapi-fe.amazon.com';
const json = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: json });
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
// deno-lint-ignore no-explicit-any
type Service = SupabaseClient<any, 'app', any>;
type Row = { id: string; asin: string; list_price: number; payout_estimate: number | null; target_cost: number | null; target_profit_rate: number | null; has_sold_before?: boolean; turnover?: string | null; gap_free?: boolean };
type Source = 'amazon' | 'keepa';

async function amazonToken(): Promise<{ id: AmazonAccountId; token: string } | null> {
  const accounts = amazonAccounts().filter(a => a.configured).sort((a, b) => Number(b.id === 'amazon-2') - Number(a.id === 'amazon-2'));
  for (const account of accounts) {
    try {
      const c = amazonCredentials(account.id);
      const r = await fetch('https://api.amazon.com/auth/o2/token', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken }),
        signal: AbortSignal.timeout(8000),
      });
      const data = await r.json().catch(() => null);
      if (r.ok && typeof data?.access_token === 'string') return { id: account.id, token: data.access_token };
    } catch { /* 次のアカウントを試す */ }
  }
  return null;
}

const spHeaders = (token: string) => ({
  'x-amz-access-token': token, 'x-amz-date': new Date().toISOString().replace(/[:-]|\.\d{3}/g, ''),
  'User-Agent': 'BussanPricePatrol/1.0 (Language=TypeScript; Platform=Supabase)', 'Content-Type': 'application/json',
});

/** 登録時・毎日の照合と同じ式：販売価格 − Amazon手数料（FBA）− 500円 */
async function payoutFor(token: string, asin: string, price: number): Promise<number | null> {
  const r = await fetch(`${endpoint}/products/fees/v0/items/${asin}/feesEstimate`, {
    method: 'POST', headers: spHeaders(token), signal: AbortSignal.timeout(9000),
    body: JSON.stringify({ FeesEstimateRequest: {
      MarketplaceId: marketplace, IsAmazonFulfilled: true, Identifier: asin,
      PriceToEstimateFees: { ListingPrice: { CurrencyCode: 'JPY', Amount: price } },
    } }),
  });
  const body = await r.json().catch(() => null);
  const result = body?.payload?.FeesEstimateResult, fee = result?.FeesEstimate?.TotalFeesEstimate;
  if (!r.ok || result?.Status !== 'Success' || fee?.CurrencyCode !== 'JPY' || typeof fee.Amount !== 'number' || fee.Amount < 0) return null;
  return Math.max(0, Math.floor(price - fee.Amount - 500));
}

async function settle(service: Service, token: string | null, row: Row, source: Source, market: number | null, detail: Record<string, unknown>, base?: number, noMarket?: string) {
  // base：今回だけの手動巡回で、巡回が書き換える前の価格と比べるとき（2026-11-30 ユーザー指定・特別対応）。普段は今の価格と比べる。
  let verdict: ReturnType<typeof decide> = decide(row.list_price, market, row.gap_free === true);
  if (base !== undefined && market !== null && market !== row.list_price) {
    const fromBase = decide(base, market);
    verdict = fromBase.apply === false && fromBase.outcome !== '同じ価格' ? fromBase
      : { apply: true, outcome: market > row.list_price ? '値上げ' : '値下げ', gap: Math.abs(market - base) / base };
  }
  let outcome: string = market === null && noMarket ? noMarket : verdict.outcome, error: string | null = null;
  if (verdict.apply && market !== null) {
    const payout = token ? await payoutFor(token, row.asin, market).catch(() => null) : null;
    if (payout === null || payout > market) {
      outcome = '手数料の見積もり失敗（反映しない）'; error = 'Amazonの手数料見積もりが返りませんでした';
    } else {
      const target = nextTarget(row.list_price, row.payout_estimate, row.target_cost, row.target_profit_rate, market, payout, row.turnover ?? null);
      const { data: saved, error: e } = await service.rpc('price_patrol_apply', {
        p_product_id: row.id, p_source: source, p_old_price: row.list_price, p_new_price: market,
        p_old_payout: row.payout_estimate, p_new_payout: payout, p_old_target: row.target_cost, p_new_target: target,
        p_detail: { ...detail, gap: 'gap' in verdict ? verdict.gap : null },
      });
      if (e || saved !== true) { outcome = '書き換えなし（途中で値が変わった）'; error = e?.message ?? null; }
    }
  }
  await service.rpc('price_patrol_record', {
    p_product_id: row.id, p_source: source, p_market: market, p_outcome: outcome, p_detail: detail, p_error: error,
  });
  return outcome;
}

/** 巡回が最初に書き換える前の価格。その後に人が価格を変えていたら使わない（今の価格と比べる）。 */
async function originalPrices(service: Service, rows: Row[]) {
  const { data, error } = await service.from('price_patrol_changes').select('product_id,old_price,new_price,changed_at,detail')
    .in('product_id', rows.map(r => r.id)).order('changed_at', { ascending: true });
  if (error) throw new Error('価格の変更履歴を読み込めませんでした');
  const first = new Map<string, number>(), last = new Map<string, number>();
  for (const c of (data ?? []) as { product_id: string; old_price: number; new_price: number; detail: { reverted?: string } | null }[]) {
    if (c.detail?.reverted) continue; // 取り消した変更は数えない
    if (!first.has(c.product_id)) first.set(c.product_id, Number(c.old_price));
    last.set(c.product_id, Number(c.new_price));
  }
  const base = new Map<string, number>();
  for (const row of rows) if (first.has(row.id) && last.get(row.id) === Number(row.list_price)) base.set(row.id, first.get(row.id)!);
  return base;
}

async function amazonRound(service: Service, started: number, auth: { token: string } | null, tally: Record<string, number>, useOriginal = false) {
  const { data, error } = await service.rpc('price_patrol_due', { p_source: 'amazon', p_limit: 20 });
  if (error) throw new Error('実績ありの商品を読み込めませんでした');
  const rows = (data ?? []) as Row[];
  if (!rows.length || !auth || Date.now() - started > 60_000) return;
  const base = useOriginal ? await originalPrices(service, rows) : new Map<string, number>();
  const r = await fetch(`${endpoint}/batches/products/pricing/v0/itemOffers`, {
    method: 'POST', headers: spHeaders(auth.token), signal: AbortSignal.timeout(30000),
    body: JSON.stringify({ requests: rows.map(row => ({
      uri: `/products/pricing/v0/items/${row.asin}/offers`, method: 'GET',
      MarketplaceId: marketplace, ItemCondition: 'Used', CustomerType: 'Consumer',
    })) }),
  });
  const body = await r.json().catch(() => null);
  if (!r.ok || !Array.isArray(body?.responses)) { tally['Amazon価格APIの失敗'] = (tally['Amazon価格APIの失敗'] ?? 0) + 1; return; }
  for (const [i, row] of rows.entries()) {
    const res = body.responses[i];
    if (res?.status?.statusCode !== 200) {
      await service.rpc('price_patrol_record', { p_product_id: row.id, p_source: 'amazon', p_market: null, p_outcome: '取得失敗',
        p_detail: null, p_error: String(res?.body?.errors?.[0]?.message ?? res?.status?.statusCode ?? '不明') });
      tally['取得失敗'] = (tally['取得失敗'] ?? 0) + 1; continue;
    }
    const offers = (res.body?.payload?.Offers ?? []) as AmazonOffer[];
    const { price, count, prices } = amazonMarketPrice(offers);
    const original = base.get(row.id);
    const outcome = await settle(service, auth.token, row, 'amazon', price,
      { fbaVeryGood: count, offers: offers.length, prices, ...(original !== undefined ? { comparedWith: original } : {}) }, original);
    tally[outcome] = (tally[outcome] ?? 0) + 1;
    if (outcome === '値上げ' || outcome === '値下げ') await sleep(1100); // 手数料APIの間隔
  }
}

const KEEPA_RESERVE = 20; // 拡張機能のために残すトークン
const KEEPA_COST = 14;    // 巡回1件で使う目安
async function keepaTokensLeft(key: string): Promise<number | null> {
  try {
    const r = await fetch('https://api.keepa.com/token?' + new URLSearchParams({ key }), { signal: AbortSignal.timeout(10000) });
    const body = await r.json().catch(() => null);
    return typeof body?.tokensLeft === 'number' ? body.tokensLeft : null;
  } catch { return null; }
}

async function keepaRound(service: Service, started: number, auth: { token: string } | null, tally: Record<string, number>) {
  const { data: key } = await service.rpc('price_patrol_keepa_key');
  if (typeof key !== 'string' || !key) { tally['Keepaキーなし'] = 1; return; }
  for (let n = 0; n < 4 && Date.now() - started < 100_000; n++) {
    // 拡張機能の「Keepaのデータ」用に、トークンを残しておく（2026-11-30 ユーザー指定）。残りの確認はトークンを使わない。
    const left = await keepaTokensLeft(key);
    if (left !== null && left < KEEPA_RESERVE + KEEPA_COST) { tally['Keepaトークンを残して待機'] = 1; return; }
    // 実績あり・実績無しをまとめて、確認が古い順に（2026-12-01 4日に1回）
    const { data, error } = await service.rpc('price_patrol_due_all', { p_limit: 1 });
    if (error) throw new Error('巡回する商品を読み込めませんでした');
    const row = ((data ?? []) as Row[])[0];
    if (!row) return;
    const params = new URLSearchParams({ key, domain: '5', asin: row.asin, offers: '20', 'only-live-offers': '0', history: '0' });
    const r = await fetch('https://api.keepa.com/product?' + params, { signal: AbortSignal.timeout(45000) });
    const body = await r.json().catch(() => ({}));
    if (r.status === 429 || !body?.products) { tally['Keepaトークン待ち'] = (tally['Keepaトークン待ち'] ?? 0) + 1; return; }
    const offers = (body.products[0]?.offers ?? []) as KeepaOffer[];
    const now = Date.now();
    const { price: keepaPrice, prices, trimmed, soldMedian, liveLowest, enough } = keepaPatrolPrice(offers, now, 'prime');
    // 自分たちがAmazonで60日以内に売った値段（読めなければ相場を出さずに次の回へ：自分の売上を見ずに下げないため）
    const since = new Date(now - 60 * 86400000 + 9 * 3600000).toISOString().slice(0, 10);
    const own = await service.from('items').select('sold_price').eq('asin', row.asin).eq('status', '販売済')
      .in('sales_channel', OWN_SALE_CHANNELS).gte('sold_on', since).not('sold_price', 'is', null);
    if (own.error) throw new Error('自分たちの売上を読み込めませんでした');
    const ownPrices = (own.data ?? []).map(x => Number(x.sold_price)).filter(p => p > 0).sort((a, b) => a - b);
    const ownMedian = ownSoldMedian(ownPrices);
    const price = withOwnSales(keepaPrice, ownMedian);
    const outcome = await settle(service, auth?.token ?? null, row, 'keepa', price,
      { rule: 'Prime・良い以上・60日以内に売れた（消えた）3件以上の上下1件を外した中央値。自分たちがAmazonで60日以内に売った値段の中央値があれば高いほう（今の最安値は記録だけ）', prices, trimmed, soldMedian, ownPrices, ownMedian, liveLowest, compare: keepaScopeCompare(offers, now), tokens: body.tokensConsumed, ...(row.gap_free === true ? { gapFree: true } : {}) },
      undefined, !enough && prices.length > 0 ? `売れた実績${MIN_SOLD}件未満（反映しない）` : undefined);
    tally[outcome] = (tally[outcome] ?? 0) + 1;
    if (typeof body.tokensLeft === 'number' && body.tokensLeft < KEEPA_RESERVE + KEEPA_COST) return; // 次の1件分と拡張機能の分が無ければ次の回へ
  }
}

export async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') return respond(405, { error: 'POSTのみ' });
  const token = req.headers.get('x-amazon-cron-token') ?? '';
  if (!/^[0-9a-f]{64}$/.test(token)) return respond(401, { error: '定期実行の認証が必要です' });
  const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false }, db: { schema: 'app' },
  }) as Service;
  const { data: verified, error } = await service.rpc('verify_amazon_cron_token', { p_token: token });
  if (error || verified !== true) return respond(401, { error: '定期実行の認証に失敗しました' });
  const input = await req.json().catch(() => ({}));
  const started = Date.now(), tally: Record<string, number> = {};
  try {
    const auth = await amazonToken();
    // baseline:'original' は 2026-11-30 の一回だけの手動巡回用（定期実行は付けないので、普段の決まりは変わらない）。
    if (input?.only === 'amazon') await amazonRound(service, started, auth, tally, input?.baseline === 'original');
    if (input?.only !== 'amazon') await keepaRound(service, started, auth, tally);
    return respond(200, { tally, ms: Date.now() - started });
  } catch (e) {
    return respond(503, { error: e instanceof Error ? e.message : '巡回に失敗しました', tally });
  }
}

if (import.meta.main) Deno.serve(handler);
