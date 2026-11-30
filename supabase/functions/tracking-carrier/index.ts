import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { carrierUrl, carriers, chooseCarrier, readResult, trackingDigits, type Carrier } from './logic.ts';

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};
const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers });
const agent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';

async function fetchResult(carrier: Carrier, no: string): Promise<string> {
  const yamato = carrier === 'yamato';
  const response = await fetch(yamato ? 'https://toi.kuronekoyamato.co.jp/cgi-bin/tneko' : carrierUrl(carrier, no), {
    method: yamato ? 'POST' : 'GET',
    body: yamato ? new URLSearchParams({ number00: '1', number01: no }) : undefined,
    headers: { 'User-Agent': agent, ...(yamato ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
    redirect: 'follow',
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error(carrier + ' ' + response.status);
  return await response.text();
}

export async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (req.method !== 'POST') return respond(405, { error: 'POSTを使用してください。' });
  const authorization = req.headers.get('authorization') ?? '';
  const token = /^Bearer\s+(\S+)$/i.exec(authorization)?.[1];
  if (!token) return respond(401, { error: 'アプリにログインしてください。' });
  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const auth = { persistSession: false, autoRefreshToken: false };
    const caller = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
      auth, db: { schema: 'app' }, global: { headers: { Authorization: authorization } },
    });
    const { data: user, error: loginError } = await caller.auth.getUser(token);
    if (loginError || !user.user) return respond(401, { error: 'アプリにログインしてください。' });
    const { data: staffId } = await caller.rpc('current_staff_id');
    if (!staffId) return respond(403, { error: 'スタッフのアカウントでログインしてください。' });

    const input = await req.json().catch(() => null);
    const no = trackingDigits(input?.tracking_no);
    if (!no) return respond(400, { error: '追跡番号の形が違います（10〜14桁の数字）。' });
    const purchased = typeof input?.purchased_at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.purchased_at) ? input.purchased_at : null;
    const service = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth, db: { schema: 'app' } });

    // 一度決まった業者は覚えておき、2回目からは問い合わせない。
    const { data: known } = await service.from('tracking_carriers').select('carrier').eq('tracking_no', no).maybeSingle();
    if (known?.carrier) return respond(200, { carrier: known.carrier, url: carrierUrl(known.carrier as Carrier, no), cached: true });

    const results = await Promise.all(carriers.map(async carrier => {
      try { return { carrier, failed: false, ...readResult(carrier, await fetchResult(carrier, no)) }; }
      catch (error) { return { carrier, failed: true, reason: error instanceof Error ? error.message : String(error), found: false, firstDate: null }; }
    }));
    const chosen = chooseCarrier(results, purchased ?? new Date().toISOString().slice(0, 10));
    if (!chosen) {
      // ヤマトのサイトはサーバーから暗号化通信がつながらない（HandshakeFailure）。日本郵便・佐川に仕入日に近い記録が
      // 無ければヤマトとみなして、ヤマトの追跡ページを開く（未登録ならヤマトの画面にそう出る）。推定なので覚えない。
      const yamatoUnreachable = results.some(result => result.carrier === 'yamato' && result.failed);
      const othersChecked = results.every(result => result.carrier === 'yamato' || !result.failed);
      if (yamatoUnreachable && othersChecked) {
        return respond(200, { carrier: 'yamato', url: carrierUrl('yamato', no), cached: false, assumed: true });
      }
      return respond(200, {
        carrier: null,
        links: Object.fromEntries(carriers.map(carrier => [carrier, carrierUrl(carrier, no)])),
        failed: results.filter(result => result.failed).map(result => result.carrier + ('reason' in result ? '（' + result.reason + '）' : '')),
      });
    }
    await service.from('tracking_carriers').upsert({
      tracking_no: no, carrier: chosen.carrier, first_date: chosen.firstDate, checked_at: new Date().toISOString(),
    });
    return respond(200, { carrier: chosen.carrier, url: carrierUrl(chosen.carrier, no), cached: false });
  } catch (error) {
    return respond(500, { error: error instanceof Error ? error.message : '配送業者を確認できませんでした。' });
  }
}

if (import.meta.main) Deno.serve(handler);
