// 仕入れの受取評価の遅れを毎日まとめる（2026-12-04 ユーザー指示：
//   「受取評価が遅れるとメルカリ・ヤフオクのアカウントが傷つく。Geminiで判断させて、遅れているものを毎日報告して」）。
export type Candidate = {
  no: number; site: string; lots: string; days: number; statuses: string[]; inspected: boolean; open_task: boolean;
};
export type Level = '遅れ' | '注意' | '問題なし';
export type Judgment = { no: number; level: Level; reason: string };
const levels: Level[] = ['遅れ', '注意', '問題なし'];

/** Geminiが使えないときの決まり：購入から7日以上は遅れ、3日以上は注意。 */
export function ruleJudge(c: Candidate): Judgment {
  if (c.days >= 7) return { no: c.no, level: '遅れ', reason: `購入から${c.days}日たっても受取評価の記録がありません` };
  if (c.days >= 3) return { no: c.no, level: '注意', reason: `購入から${c.days}日。届いていれば評価が必要です` };
  return { no: c.no, level: '問題なし', reason: '購入から日が浅い' };
}

/** Geminiの結果を確かめる。全候補にちょうど1つずつ判断がなければ使わない。 */
export function parseJudgments(raw: unknown, candidates: Candidate[]): Judgment[] | null {
  const items = (raw as { items?: unknown })?.items;
  if (!Array.isArray(items) || items.length !== candidates.length) return null;
  const known = new Set(candidates.map(c => c.no)), seen = new Set<number>();
  const result: Judgment[] = [];
  for (const item of items) {
    const { no, level, reason } = (item ?? {}) as Record<string, unknown>;
    if (typeof no !== 'number' || !known.has(no) || seen.has(no) || !levels.includes(level as Level)
        || typeof reason !== 'string' || !reason.trim() || reason.length > 120) return null;
    seen.add(no);
    result.push({ no, level: level as Level, reason: reason.trim() });
  }
  return result.sort((a, b) => a.no - b.no);
}

const jstDate = (now: number) => new Date(now + 9 * 3600000);

/** プッシュ通知の本文（250文字まで）。遅れ→注意の順に、日数の多いものから並べる。 */
export function buildMessage(judgments: Judgment[], candidates: Candidate[], now = Date.now()): string {
  const d = jstDate(now), head = `受取評価の確認（${d.getUTCMonth() + 1}/${d.getUTCDate()}）：`;
  const byNo = new Map(candidates.map(c => [c.no, c]));
  const late = judgments.filter(j => j.level === '遅れ'), warn = judgments.filter(j => j.level === '注意');
  if (!late.length && !warn.length) return head + `遅れ・注意はありません（未評価の記録${candidates.length}件）`;
  const label = (j: Judgment) => { const c = byNo.get(j.no)!; return `【${c.lots}】${c.site}${c.days}日`; };
  const order = (list: Judgment[]) => [...list].sort((a, b) => (byNo.get(b.no)!.days - byNo.get(a.no)!.days) || a.no - b.no);
  let text = head + `遅れ${late.length}件・注意${warn.length}件｜`;
  const parts = [...order(late).map(j => '遅れ' + label(j)), ...order(warn).map(j => '注意' + label(j))];
  let shown = 0;
  for (const part of parts) {
    const rest = parts.length - shown - 1;
    const tail = rest > 0 ? `…ほか${rest}件` : '';
    const next = (shown ? '、' : '') + part;
    if ((text + next + tail).length > 250) break;
    text += next; shown++;
  }
  if (shown < parts.length) text += `…ほか${parts.length - shown}件`;
  return text.slice(0, 250);
}

export const geminiInstruction = [
  'あなたは中古品の仕入れ（買い手）の受取評価を管理する担当です。日本語で答えます。',
  '各行は、メルカリ・ヤフオク・Yahoo!フリマで買った商品のうち、受取評価（受取連絡）の記録がまだないものです。',
  'days は購入日からの日数。statuses は社内の在庫の状態で、「検品中」「商品登録前」「出品中」「取引中」「販売済」「動作不良」などは商品が届いていることを示します。',
  'inspected は検品済みか、open_task は受取評価のやることが出ているかです。',
  '届いた商品の受取評価が遅れると、出品者に迷惑がかかり、こちらのアカウントの評価や取引に悪い影響が出ます。通常は購入から2〜4日で届くので、届いた後はすぐ評価するのが原則です。',
  '各行を「遅れ」（すぐ評価が必要）「注意」（届いていれば評価が必要）「問題なし」のどれかに判断し、理由を60文字以内で書いてください。',
  '購入からかなり日がたって販売済みなどのものは、サイトでは評価済みで記録だけがない可能性もあるので、その場合は理由に「サイトで確認」と書いてください。',
  '入力にない事実を作らないでください。すべての行について、no を1回ずつ返してください。',
].join('\n');

export const geminiSchema = {
  type: 'OBJECT',
  properties: {
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { no: { type: 'INTEGER' }, level: { type: 'STRING', enum: levels }, reason: { type: 'STRING' } },
        required: ['no', 'level', 'reason'],
      },
    },
  },
  required: ['items'],
};
