import { parseJudgments, type Pending } from './logic.ts';
const assert = (ok: unknown, message: string) => { if (!ok) throw new Error(message); };
const p = (id: string): Pending => ({ id, comment: 'x', title: null });

Deno.test('Gemini judgments must cover every item exactly once', () => {
  const ps = [p('a'), p('b')];
  assert(parseJudgments({ items: [{ id: 'a', cause: 'body', reason: 'r' }, { id: 'b', cause: 'remote', reason: 'r' }] }, ps)?.length === 2, 'valid result rejected');
  assert(parseJudgments({ items: [{ id: 'a', cause: 'body', reason: 'r' }] }, ps) === null, 'missing item accepted');
  assert(parseJudgments({ items: [{ id: 'a', cause: 'body', reason: 'r' }, { id: 'a', cause: 'body', reason: 'r' }] }, ps) === null, 'duplicate accepted');
  assert(parseJudgments({ items: [{ id: 'a', cause: 'maybe', reason: 'r' }, { id: 'b', cause: 'body', reason: 'r' }] }, ps) === null, 'bad cause accepted');
});
