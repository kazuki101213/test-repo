import { buildMessage, parseJudgments, ruleJudge, type Candidate } from './logic.ts';
const assert = (ok: unknown, message: string) => { if (!ok) throw new Error(message); };
const c = (no: number, days: number): Candidate => ({ no, site: 'メルカリ', lots: String(2400 + no), days, statuses: ['検品中'], inspected: false, open_task: false });

Deno.test('rule judge: 7 days late, 3 days caution', () => {
  assert(ruleJudge(c(1, 7)).level === '遅れ' && ruleJudge(c(2, 3)).level === '注意' && ruleJudge(c(3, 2)).level === '問題なし', 'wrong rule levels');
});

Deno.test('Gemini judgments must cover every candidate exactly once', () => {
  const cs = [c(1, 9), c(2, 4)];
  assert(parseJudgments({ items: [{ no: 1, level: '遅れ', reason: 'a' }, { no: 2, level: '注意', reason: 'b' }] }, cs)?.length === 2, 'valid result rejected');
  assert(parseJudgments({ items: [{ no: 1, level: '遅れ', reason: 'a' }] }, cs) === null, 'missing row accepted');
  assert(parseJudgments({ items: [{ no: 1, level: '遅れ', reason: 'a' }, { no: 1, level: '注意', reason: 'b' }] }, cs) === null, 'duplicate accepted');
  assert(parseJudgments({ items: [{ no: 1, level: '大丈夫', reason: 'a' }, { no: 2, level: '注意', reason: 'b' }] }, cs) === null, 'unknown level accepted');
});

Deno.test('message lists late items first, longest first, within 250 characters', () => {
  const cs = Array.from({ length: 40 }, (_, i) => c(i + 1, 40 - i));
  const js = cs.map(ruleJudge);
  const m = buildMessage(js, cs, Date.UTC(2026, 11, 4, 0));
  assert(m.length <= 250 && m.startsWith('受取評価の確認（12/4）：遅れ34件・注意4件｜遅れ【2401】メルカリ40日') && m.includes('…ほか'), m);
  assert(buildMessage([ruleJudge(c(1, 1))], [c(1, 1)], Date.UTC(2026, 11, 4, 0)) === '受取評価の確認（12/4）：遅れ・注意はありません（未評価の記録1件）', 'empty message');
});
