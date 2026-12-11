// 動作不良の原因を10分ごと（pg_cron）に Gemini で判断して保存する（2026-12-12 ユーザー指示）。
// 受取評価は、本体が原因なら本体を、リモコンが原因ならリモコンを送らない（判断が出るまではどちらも送らない側に倒す）。
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { geminiInstruction, geminiSchema, parseJudgments, type Pending } from './logic.ts';

const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

async function md5(text: string): Promise<string> {
  const { createHash } = await import('node:crypto');
  return createHash('md5').update(text, 'utf8').digest('hex');
}

async function geminiJudge(pending: Pending[]) {
  const key = Deno.env.get('GEMINI_API_KEY');
  const model = Deno.env.get('GEMINI_RECEIPT_MODEL') || Deno.env.get('GEMINI_KEYWORDS_MODEL') || 'gemini-3.5-flash-lite';
  if (!key || !/^gemini-[a-z0-9.-]+$/.test(model) || !pending.length) return null;
  try {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, signal: AbortSignal.timeout(40_000),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: geminiInstruction }] },
        contents: [{ role: 'user', parts: [{ text: JSON.stringify(pending.map(({ id, comment, title }) => ({ id, title, comment }))) }] }],
        generationConfig: { maxOutputTokens: 8000, responseMimeType: 'application/json', responseSchema: geminiSchema },
      }),
    });
    if (!response.ok) return null;
    const candidate = (await response.json()).candidates?.[0];
    if (candidate?.finishReason !== 'STOP') return null;
    return parseJudgments(JSON.parse(candidate.content?.parts?.map((p: { text?: string }) => p.text ?? '').join('') ?? ''), pending);
  } catch {
    return null;
  }
}

export async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') return respond(405, { error: 'POSTのみ' });
  const token = req.headers.get('x-amazon-cron-token') ?? '';
  if (!/^[0-9a-f]{64}$/.test(token)) return respond(401, { error: '定期実行の認証が必要です' });
  const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false }, db: { schema: 'app' },
  });
  const { data: verified, error: authError } = await service.rpc('verify_amazon_cron_token', { p_token: token });
  if (authError || verified !== true) return respond(401, { error: '定期実行の認証に失敗しました' });
  const input = await req.json().catch(() => ({}));
  const { data: rows, error } = await service.rpc('malfunction_cause_pending', { p_limit: 20 });
  if (error || !Array.isArray(rows)) return respond(503, { error: '判断待ちを読み込めません' });
  const pending = rows as Pending[];
  if (!pending.length) return respond(200, { pending: 0, saved: 0 });
  const judgments = await geminiJudge(pending);
  if (!judgments) return respond(502, { pending: pending.length, error: 'Geminiの判断を得られませんでした（次の回にやり直します）' });
  const payload = await Promise.all(judgments.map(async (j) => ({
    ...j, comment_md5: await md5(pending.find((p) => p.id === j.id)?.comment ?? ''),
  })));
  if (input?.dryRun === true) return respond(200, { pending: pending.length, judgments: payload });
  const { data: saved, error: saveError } = await service.rpc('save_malfunction_causes', { p_judgments: payload });
  if (saveError) return respond(503, { error: '判断を保存できません' });
  return respond(200, { pending: pending.length, saved });
}

if (import.meta.main) Deno.serve(handler);
