// 仕入れの受取評価の遅れを毎日まとめる（2026-12-04 ユーザー指示：
//   「受取評価が遅れるとメルカリ・ヤフオクのアカウントが傷つく。Geminiで判断させて、遅れているものを毎日報告して」）。
// 2026-12-23 ユーザー指示：「各サイトの決まり（受け取ってから2日以内、発送してから9日以内など）に
//   引っかかる危険なものだけ通知して。SKU・商品ID・型番を出して」→ Geminiをやめ、サイトごとの期限で決める。
export type Candidate = {
  no: number; site: string; lots: string; days: number; statuses: string[]; inspected: boolean; open_task: boolean;
  item_id?: string; url?: string | null; skus?: string; models?: string; purchased_on?: string; received_on?: string | null;
  /** 追跡番号が入った日（日本時間）。2026-12-24 ユーザー指示で、この2日後に届いたとみなす。 */
  tracking_on?: string | null;
};
export type Level = '遅れ' | '注意' | '問題なし';
export type Judgment = { no: number; level: Level; reason: string };

const DAY = 86400000;
/** 期限が過ぎてから、この日数のあいだは「遅れ」として出す。それより古いものは、サイトで取引が終わっているため出さない。 */
export const EXPIRED_SHOW_DAYS = 7;

/** 日本時間の日付（YYYY-MM-DD）に日数を足し、その日の時刻（日本時間）をUTCのミリ秒で返す。 */
function jstAt(date: string, plusDays: number, hour: number): number {
  const [y, m, d] = date.slice(0, 10).split('-').map(Number);
  return Date.UTC(y, m - 1, d + plusDays, hour - 9);
}

/**
 * サイトごとの自動完了（受取評価なしで取引が終わる）の期限。発送日の記録がないので、発送日の代わりに購入日を使う
 * （発送は購入より後なので、期限は実際より早めに出る）。届いた日は received_on（社内で受け取った日）を使う。
 * - メルカリ：らくらくメルカリ便・ゆうゆうメルカリ便は配達完了から2日後の13時、その他は発送通知から9日後の13時
 *   （help.jp.mercari.com/guide/articles/115、ゆうゆうは2026/12/15購入分から配達完了基準）。
 * - メルカリShops：購入者の評価は必須ではない（help.jp.mercari.com/guide/articles/1260）ので対象外。
 * - ヤフオク：受け取り連絡がなくても支払いから14日後に出品者へ入金される。
 * - Yahoo!フリマ：受取評価がなくても購入日の15日後の正午ごろに売上金に反映（おまかせ配送は29日後。早いほうを使う）。
 * - ラクマ：発送通知の翌日から5日で出品者が「受取確認申請」をできる（公式ページは読めず、解説記事より）。
 */
/** メルカリShopsの購入か。分かっている形（ShopsのURL、22文字の英数字、order_ で始まる番号）だけをShopsとみなし、
 *  見慣れない形は通常のメルカリとして期限を確かめる（通知が漏れないほうを取る）。 */
export function isMercariShops(c: Candidate): boolean {
  const id = c.item_id ?? '';
  if (/^m\d+$/.test(id)) return false;
  return /\/shops\//.test(c.url ?? '') || /^[A-Za-z0-9]{22}$/.test(id) || /^order_/.test(id);
}

export function deadline(c: Candidate): { at: number; basis: string } | null {
  if (!c.purchased_on) return null;
  if (c.site === 'メルカリ') {
    if (isMercariShops(c)) return null;
    // 届いた日が分かれば到着から2日（匿名配送）。分からなければ発送から9日（発送日の代わりに購入日）。
    // 発送が遅れた取引で購入日の9日後を使うと、まだ間に合うものを「終わった」とみなしてしまうため、早いほうは取らない。
    // 届いた日は、納品アプリで受け取った日と「追跡番号が入った日＋2日」（配達はだいたい1〜2日で終わる）の早いほう。
    const fromTracking = c.tracking_on ? jstAt(c.tracking_on, 2, 0) : null;
    const fromReceived = c.received_on ? jstAt(c.received_on, 0, 0) : null;
    if (fromTracking !== null && (fromReceived === null || fromTracking < fromReceived)) {
      return { at: fromTracking + 2 * DAY + 13 * 3600000, basis: '追跡番号＋2日で到着とみなし、到着から2日' };
    }
    if (c.received_on) return { at: jstAt(c.received_on, 2, 13), basis: '到着から2日' };
    return { at: jstAt(c.purchased_on, 9, 13), basis: '発送から9日' };
  }
  if (c.site === 'ヤフオク') return { at: jstAt(c.purchased_on, 14, 0), basis: '支払いから14日' };
  if (c.site === 'Yahoo!フリマ') return { at: jstAt(c.purchased_on, 15, 12), basis: '購入から15日' };
  if (c.site === 'ラクマ') return { at: jstAt(c.purchased_on, 5, 0), basis: '発送から5日' };
  return null;
}

const md = (ms: number) => { const d = new Date(ms + 9 * 3600000); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`; };
const hm = (ms: number) => { const d = new Date(ms + 9 * 3600000); return d.getUTCHours() ? `${md(ms)} ${d.getUTCHours()}時` : md(ms); };

/** 期限が過ぎた（7日以内）なら遅れ、明日の終わりまでに期限が来るなら注意、それ以外は問題なし。 */
export function ruleJudge(c: Candidate, now = Date.now()): Judgment {
  const d = deadline(c);
  if (!d) return { no: c.no, level: '問題なし', reason: c.site === 'メルカリ' ? 'メルカリShopsは評価が必須ではない' : '期限の決まりがない' };
  const today = new Date(now + 9 * 3600000).toISOString().slice(0, 10);
  const endOfTomorrow = jstAt(today, 2, 0);
  if (d.at <= now) {
    if (now - d.at > EXPIRED_SHOW_DAYS * DAY) return { no: c.no, level: '問題なし', reason: `期限${hm(d.at)}から${EXPIRED_SHOW_DAYS}日以上たち、取引は終わっている見込み` };
    return { no: c.no, level: '遅れ', reason: `期限切れ（${d.basis}：${hm(d.at)}）` };
  }
  if (d.at <= endOfTomorrow) return { no: c.no, level: '注意', reason: `期限${hm(d.at)}（${d.basis}）` };
  return { no: c.no, level: '問題なし', reason: `期限${hm(d.at)}（${d.basis}）` };
}

const jstDate = (now: number) => new Date(now + 9 * 3600000);

/** プッシュ通知の本文（250文字まで）。危険なもの（遅れ・注意）だけを、SKU・商品ID・型番つきで期限の早い順に並べる。 */
export function buildMessage(judgments: Judgment[], candidates: Candidate[], now = Date.now()): string | null {
  const d = jstDate(now), head = `受取評価の期限（${d.getUTCMonth() + 1}/${d.getUTCDate()}）：`;
  const byNo = new Map(candidates.map(c => [c.no, c]));
  const risky = judgments.filter(j => j.level !== '問題なし');
  if (!risky.length) return null;
  const late = risky.filter(j => j.level === '遅れ').length, warn = risky.length - late;
  const at = (j: Judgment) => deadline(byNo.get(j.no)!)?.at ?? 0;
  const label = (j: Judgment) => {
    const c = byNo.get(j.no)!, dl = deadline(c)!;
    return `${j.level === '遅れ' ? '期限切れ' : '期限' + hm(dl.at)} ${c.skus || c.lots}｜${c.item_id ?? ''}｜${c.models || '型番なし'}｜${c.site}`;
  };
  const parts = [...risky].sort((a, b) => at(a) - at(b) || a.no - b.no).map(label);
  let text = head + `期限切れ${late}件・期限が近い${warn}件\n`;
  let shown = 0;
  for (const part of parts) {
    const rest = parts.length - shown - 1;
    const tail = rest > 0 ? `\n…ほか${rest}件` : '';
    const next = (shown ? '\n' : '') + part;
    if ((text + next + tail).length > 250) {
      // 1件も載らないときは、最初の1件を切り詰めてでも載せる（SKU・商品IDが先に来る並び）。
      if (!shown) { text += next.slice(0, Math.max(0, 250 - text.length - tail.length)); shown++; }
      break;
    }
    text += next; shown++;
  }
  if (shown < parts.length) text += `\n…ほか${parts.length - shown}件`;
  return text.slice(0, 250);
}
