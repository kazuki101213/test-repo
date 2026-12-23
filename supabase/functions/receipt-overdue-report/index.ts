// 仕入れの受取評価の期限を毎朝9時（pg_cron）に確かめ、危険なものだけ管理アプリへプッシュ通知する
// （2026-12-04 ユーザー指示。2026-12-23 からサイトごとの期限で判定し、危険なものが無い日は通知しない）。
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { buildMessage, ruleJudge, type Candidate } from './logic.ts';

const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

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
  const candidates = rows as Candidate[];
  const now = Date.now();
  const judgments = candidates.map(c => ruleJudge(c, now));
  const message = buildMessage(judgments, candidates, now);
  if (input?.dryRun === true) return respond(200, { source: 'site-rule', message, judgments, candidates });
  const today = new Date(now + 9 * 3600000).toISOString().slice(0, 10);
  const { data: saved, error: saveError } = await service.rpc('save_receipt_overdue_report', {
    p_date: today, p_candidates: candidates, p_judgments: judgments, p_message: message, p_source: 'site-rule',
  });
  if (saveError) return respond(503, { error: '報告を保存できません' });
  return respond(200, { saved, source: 'site-rule', message });
}

if (import.meta.main) Deno.serve(handler);
