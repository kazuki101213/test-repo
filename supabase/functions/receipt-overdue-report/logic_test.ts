import { buildMessage, deadline, ruleJudge, type Candidate } from './logic.ts';
const assert = (ok: unknown, message: string) => { if (!ok) throw new Error(message); };
const c = (no: number, site: string, purchased_on: string, received_on: string | null = null, item_id = `m${1000 + no}`): Candidate => ({
  no, site, lots: String(2600 + no), days: 0, statuses: ['検品中'], inspected: false, open_task: false,
  item_id, skus: `${2600 + no}-AALL-20261220-100`, models: `MODEL-${no}`, purchased_on, received_on,
});
// 2026-12-23 9:00（日本時間）
const NOW = Date.UTC(2026, 11, 23, 0);
const jst = (y: number, m: number, d: number, h: number) => Date.UTC(y, m - 1, d, h - 9);

Deno.test('メルカリ：届いた日があれば到着から2日後13時、なければ購入から9日後13時', () => {
  assert(deadline(c(1, 'メルカリ', '2026-12-20', '2026-12-21'))!.at === jst(2026, 12, 23, 13), '到着基準');
  assert(deadline(c(2, 'メルカリ', '2026-12-03', '2026-12-17'))!.at === jst(2026, 12, 19, 13), '発送が遅れた取引も到着基準');
  assert(deadline(c(3, 'メルカリ', '2026-12-20'))!.basis === '発送から9日', '到着日なし');
  assert(deadline(c(4, 'メルカリ', '2026-12-20', null, '2JaT3WazbqfSevvCpqB4xH')) === null, 'メルカリShopsは対象外');
  assert(deadline({ ...c(5, 'メルカリ', '2026-12-20', null, 'x123'), url: 'https://jp.mercari.com/shops/product/x123' }) === null, 'ShopsのURL');
  assert(deadline(c(6, 'メルカリ', '2026-12-20', null, 'abc-unknown')) !== null, '見慣れない形は通常のメルカリとして見る');
});

Deno.test('ヤフオク14日・Yahoo!フリマ15日正午・ラクマ5日', () => {
  assert(deadline(c(1, 'ヤフオク', '2026-12-09'))!.at === jst(2026, 12, 23, 0), 'ヤフオク');
  assert(deadline(c(2, 'Yahoo!フリマ', '2026-12-09'))!.at === jst(2026, 12, 24, 12), 'Yahoo!フリマ');
  assert(deadline(c(3, 'ラクマ', '2026-12-20'))!.at === jst(2026, 12, 25, 0), 'ラクマ');
});

Deno.test('期限切れ7日以内は遅れ、明日中は注意、古すぎるものと先のものは出さない', () => {
  assert(ruleJudge(c(1, 'メルカリ', '2026-12-18', '2026-12-19'), NOW).level === '遅れ', '期限切れ');
  assert(ruleJudge(c(2, 'メルカリ', '2026-12-20', '2026-12-21'), NOW).level === '注意', '今日13時');
  assert(ruleJudge(c(3, 'メルカリ', '2026-12-21', '2026-12-22'), NOW).level === '注意', '明日13時');
  assert(ruleJudge(c(4, 'メルカリ', '2026-12-22', '2026-12-23'), NOW).level === '問題なし', 'あさって');
  assert(ruleJudge(c(5, 'ヤフオク', '2026-11-01'), NOW).level === '問題なし', '古すぎる');
  assert(ruleJudge(c(6, 'メルカリ', '2026-12-01', null, '2JaT3WazbqfSevvCpqB4xH'), NOW).level === '問題なし', 'Shops');
});

Deno.test('通知：危険なものだけ、SKU・商品ID・型番つき、250文字以内、無ければ送らない', () => {
  const cs = [c(1, 'メルカリ', '2026-12-18', '2026-12-19'), c(2, 'メルカリ', '2026-12-21', '2026-12-22'), c(3, 'メルカリ', '2026-12-22', '2026-12-23')];
  const m = buildMessage(cs.map(x => ruleJudge(x, NOW)), cs, NOW)!;
  assert(m.startsWith('受取評価の期限（12/23）：期限切れ1件・期限が近い1件\n期限切れ 2601-AALL-20261220-100｜m1001｜MODEL-1｜メルカリ'), m);
  assert(m.includes('期限12/24 13時 2602-AALL-20261220-100｜m1002｜MODEL-2') && !m.includes('m1003'), m);
  const many = Array.from({ length: 20 }, (_, i) => c(i + 1, 'メルカリ', '2026-12-18', '2026-12-19'));
  const mm = buildMessage(many.map(x => ruleJudge(x, NOW)), many, NOW)!;
  assert(mm.length <= 250 && mm.includes('…ほか'), mm);
  assert(buildMessage([ruleJudge(cs[2], NOW)], [cs[2]], NOW) === null, '危険なものが無い日は送らない');
  const long = [{ ...c(1, 'メルカリ', '2026-12-18', '2026-12-19'), skus: 'S'.repeat(300) }, c(2, 'メルカリ', '2026-12-18', '2026-12-19')];
  const ml = buildMessage(long.map(x => ruleJudge(x, NOW)), long, NOW)!;
  assert(ml.length <= 250 && ml.includes('期限切れ SSS') && ml.endsWith('S\n…ほか1件') && ml.split('…ほか').length === 2, ml);
});

Deno.test('境目：期限ちょうどは遅れ、7日ちょうどまで出し、それを過ぎたら出さない', () => {
  const x = c(1, 'ヤフオク', '2026-12-09'); // 期限 12/23 0時
  const at = jst(2026, 12, 23, 0);
  assert(ruleJudge(x, at - 1).level === '注意' && ruleJudge(x, at).level === '遅れ', '期限ちょうど');
  assert(ruleJudge(x, at + 7 * 86400000).level === '遅れ' && ruleJudge(x, at + 7 * 86400000 + 1).level === '問題なし', '7日');
});

Deno.test('メルカリ：追跡番号が入った日＋2日で届いたとみなす（受け取った日より早ければそちら）', () => {
  // 追跡番号12/18 → 12/20に到着とみなす → 12/22 13時が期限
  const t = deadline({ ...c(1, 'メルカリ', '2026-12-17'), tracking_on: '2026-12-18' })!;
  assert(t.at === jst(2026, 12, 22, 13) && t.basis.startsWith('追跡番号'), 'まだ受け取っていなくても追跡番号から');
  assert(deadline({ ...c(2, 'メルカリ', '2026-12-17', '2026-12-22'), tracking_on: '2026-12-18' })!.at === jst(2026, 12, 22, 13), '受け取りが遅れたら追跡番号のほう');
  assert(deadline({ ...c(3, 'メルカリ', '2026-12-17', '2026-12-19'), tracking_on: '2026-12-18' })!.at === jst(2026, 12, 21, 13), '先に受け取ったら受け取った日');
  assert(deadline({ ...c(4, 'メルカリ', '2026-12-17', '2026-12-20'), tracking_on: '2026-12-18' })!.basis === '到着から2日', '同じ日なら受け取った日');
  assert(deadline({ ...c(5, 'ヤフオク', '2026-12-09'), tracking_on: '2026-12-10' })!.at === jst(2026, 12, 23, 0), 'ほかのサイトは変わらない');
});
