// 2026-12-01 ユーザー依頼：指定ASINの相場をKeepaで手動確認する（価格巡回と同じ定期実行の認証、キーはサーバー内だけで使う）。書き込みはしない。
// 2026-12-02：本番（v1）にだけあったため、本番の中身をそのままリポジトリへ保存した。
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
const EPOCH = 21564000;
const respond = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });
const cond: Record<number, string> = { 1: '新品', 2: 'ほぼ新品', 3: '非常に良い', 4: '良い', 5: '可' };
Deno.serve(async (req) => {
  if (req.method !== 'POST') return respond(405, { error: 'POSTのみ' });
  const token = req.headers.get('x-amazon-cron-token') ?? '';
  if (!/^[0-9a-f]{64}$/.test(token)) return respond(401, { error: '認証が必要です' });
  const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false }, db: { schema: 'app' } });
  const { data: ok } = await service.rpc('verify_amazon_cron_token', { p_token: token });
  if (ok !== true) return respond(401, { error: '認証に失敗しました' });
  const input = await req.json().catch(() => ({}));
  const asins = (Array.isArray(input?.asins) ? input.asins : []).filter((a: unknown) => typeof a === 'string' && /^[A-Z0-9]{10}$/.test(a)).slice(0, 5);
  if (!asins.length) return respond(400, { error: 'ASINなし' });
  const { data: key } = await service.rpc('price_patrol_keepa_key');
  if (typeof key !== 'string' || !key) return respond(500, { error: 'キーなし' });
  const t = await (await fetch('https://api.keepa.com/token?' + new URLSearchParams({ key }))).json();
  if ((t?.tokensLeft ?? 0) < 20 + asins.length * 14) return respond(200, { wait: true, tokensLeft: t?.tokensLeft });
  const r = await fetch('https://api.keepa.com/product?' + new URLSearchParams({ key, domain: '5', asin: asins.join(','), offers: '20', 'only-live-offers': '0', history: '0', stats: '90' }));
  const body = await r.json();
  const now = Date.now();
  const out = (body?.products ?? []).map((p: any) => {
    const offers = (p.offers ?? []).map((o: any) => {
      const c = o.offerCSV ?? []; let price = null;
      for (let i = c.length - 3; i >= 0; i -= 3) if (c[i + 1] > 0) { price = c[i + 1] + Math.max(0, c[i + 2]); break; }
      const seen = o.lastSeen ? Math.round((now - (o.lastSeen + EPOCH) * 60000) / 86400000) : null;
      return { c: cond[o.condition] ?? String(o.condition), fba: !!o.isFBA, prime: !!o.isPrime, price, daysAgo: seen };
    }).filter((o: any) => o.c !== '新品');
    const s = p.stats ?? {};
    const pick = (arr: any) => Array.isArray(arr) ? { used: arr[2], likeNew: arr[19], veryGood: arr[20], good: arr[21] } : null;
    return { asin: p.asin, title: p.title, salesRankDrops30: s.salesRankDrops30, salesRankDrops90: s.salesRankDrops90, current: pick(s.current), avg90: pick(s.avg90), offers };
  });
  return respond(200, { tokensConsumed: body?.tokensConsumed, tokensLeft: body?.tokensLeft, products: out });
});
