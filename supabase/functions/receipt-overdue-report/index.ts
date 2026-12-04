// 仕入れの受取評価の遅れを毎朝9時（pg_cron）にGeminiで判断し、管理アプリへプッシュ通知する（2026-12-04 ユーザー指示）。
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { buildMessage, geminiInstruction, geminiSchema, parseJudgments, ruleJudge, type Candidate, type Judgment } from './logic.ts';

const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

async function geminiJudge(candidates: Candidate[]): Promise<Judgment[] | null> {
  const key = Deno.env.get('GEMINI_API_KEY');
  const model = Deno.env.get('GEMINI_RECEIPT_MODEL') || Deno.env.get('GEMINI_KEYWORDS_MODEL') || 'gemini-3.5-flash-lite';
  if (!key || !/^gemini-[a-z0-9.-]+$/.test(model) || !candidates.length) return null;
  try {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, signal: AbortSignal.timeout(40_000),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: geminiInstruction }] },
        contents: [{ role: 'user', parts: [{ text: JSON.stringify(candidates) }] }],
        generationConfig: { maxOutputTokens: 8000, responseMimeType: 'application/json', responseSchema: geminiSchema },
      }),
    });
    if (!response.ok) return null;
    const candidate = (await response.json()).candidates?.[0];
    if (candidate?.finishReason !== 'STOP') return null;
    return parseJudgments(JSON.parse(candidate.content?.parts?.map((p: { text?: string }) => p.text ?? '').join('') ?? ''), candidates);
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
  const { data: rows, error } = await service.rpc('receipt_overdue_candidates');
  if (error || !Array.isArray(rows)) return respond(503, { error: '受取評価の候補を読み込めません' });
  const candidates = rows as (Candidate & { item_id: string })[];
  const forGemini = candidates.map(({ no, site, lots, days, statuses, inspected, open_task }) => ({ no, site, lots, days, statuses, inspected, open_task }));
  const gemini = await geminiJudge(forGemini);
  const judgments = gemini ?? candidates.map(ruleJudge);
  const message = buildMessage(judgments, candidates);
  if (input?.dryRun === true) return respond(200, { source: gemini ? 'gemini' : 'rule', message, judgments, candidates });
  const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const { data: saved, error: saveError } = await service.rpc('save_receipt_overdue_report', {
    p_date: today, p_candidates: candidates, p_judgments: judgments, p_message: message, p_source: gemini ? 'gemini' : 'rule',
  });
  if (saveError) return respond(503, { error: '報告を保存できません' });
  return respond(200, { saved, source: gemini ? 'gemini' : 'rule', message });
}

if (import.meta.main) Deno.serve(handler);
