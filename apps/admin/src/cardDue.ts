// 2026-12-23 ユーザー指示：カードの引き落とし日の前の営業日までに、Amazonの売上を誰にいくら振り込むかをすぐ出す。
// 日付はすべて日本時間の 'YYYY-MM-DD' の文字列で扱う。

/** 引き落とし日（毎月）。26日と27日は同じ回として、早いほうの前の営業日を期限にする。 */
export const CARD_CYCLES: readonly { label: string; days: readonly { day: number; card: string }[] }[] = [
  { label: '4日', days: [{ day: 4, card: 'セゾン' }] },
  // アメックスの公式の引き落とし日は10日・21日・26日だけで、27日は無い（2026-12-23 公式FAQで確認）。26日として扱う。
  { label: '26日・27日', days: [{ day: 26, card: 'アメックス' }, { day: 27, card: 'PayPayカード' }] },
];

/** Amazonが支払いを実行（申請）してから銀行に入るまでの営業日数。2026-12の実績8回のうち7回が2営業日（1回だけ3営業日）。 */
export const PAYOUT_ARRIVAL_BUSINESS_DAYS = 2;

const pad = (n: number) => String(n).padStart(2, '0');
export const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const parts = (value: string) => value.split('-').map(Number) as [number, number, number];
const utc = (value: string) => { const [y, m, d] = parts(value); return new Date(Date.UTC(y, m - 1, d)); };
const fromUtc = (date: Date) => ymd(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
export const addDays = (value: string, days: number) => { const date = utc(value); date.setUTCDate(date.getUTCDate() + days); return fromUtc(date); };
export const weekday = (value: string) => utc(value).getUTCDay();

/** 日時（ISO）を日本時間の日付にする。 */
export function jstDate(iso: string): string {
  return fromUtc(new Date(new Date(iso).getTime() + 9 * 3600 * 1000));
}

// n回目の月曜日
const nthMonday = (y: number, m: number, n: number) => {
  const first = weekday(ymd(y, m, 1));
  return ymd(y, m, 1 + ((8 - first) % 7) + (n - 1) * 7);
};

const holidayCache = new Map<number, Set<string>>();
/** 日本の祝日（振替休日・国民の休日を含む）。2020年以降の決まりで計算する。 */
export function japaneseHolidays(y: number): Set<string> {
  const cached = holidayCache.get(y);
  if (cached) return cached;
  const base = new Set<string>([
    ymd(y, 1, 1), nthMonday(y, 1, 2), ymd(y, 2, 11), ymd(y, 2, 23),
    ymd(y, 3, Math.floor(20.8431 + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4))),
    ymd(y, 4, 29), ymd(y, 5, 3), ymd(y, 5, 4), ymd(y, 5, 5),
    nthMonday(y, 7, 3), ymd(y, 8, 11), nthMonday(y, 9, 3),
    ymd(y, 9, Math.floor(23.2488 + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4))),
    nthMonday(y, 10, 2), ymd(y, 11, 3), ymd(y, 11, 23),
  ]);
  const all = new Set(base);
  // 国民の休日：祝日にはさまれた平日
  for (const day of base) {
    const next = addDays(day, 1), after = addDays(day, 2);
    if (base.has(after) && !base.has(next) && weekday(next) !== 0) all.add(next);
  }
  // 振替休日：日曜の祝日のあと、最初の祝日でない日
  for (const day of [...base].sort()) {
    if (weekday(day) !== 0) continue;
    let next = addDays(day, 1);
    while (all.has(next)) next = addDays(next, 1);
    all.add(next);
  }
  holidayCache.set(y, all);
  return all;
}

/** 銀行の営業日か（土日・祝日・12/31〜1/3は休み）。 */
export function isBusinessDay(value: string): boolean {
  const [y, m, d] = parts(value);
  const w = weekday(value);
  if (w === 0 || w === 6) return false;
  if ((m === 12 && d === 31) || (m === 1 && d <= 3)) return false;
  return !japaneseHolidays(y).has(value);
}

/** その日が休みなら次の営業日（その日が営業日ならその日）。カードの引き落とし日のずれ方。 */
export function onOrNextBusinessDay(value: string): string {
  let day = value;
  while (!isBusinessDay(day)) day = addDays(day, 1);
  return day;
}

/** その日より前の、最初の営業日。 */
export function previousBusinessDay(value: string): string {
  let day = addDays(value, -1);
  while (!isBusinessDay(day)) day = addDays(day, -1);
  return day;
}

/** その日のあと、n回目の営業日（その日は数えない）。 */
export function addBusinessDays(value: string, n: number): string {
  let day = value, count = 0;
  while (count < n) { day = addDays(day, 1); if (isBusinessDay(day)) count += 1; }
  return day;
}

export interface CardCycle {
  key: string;
  label: string;
  /** 着金の期限（この日までに着金してほしい） */
  deadline: string;
  withdrawals: { card: string; scheduled: string; actual: string }[];
}

/** その月の回（4日・26日/27日）。 */
function cyclesOfMonth(y: number, m: number): CardCycle[] {
  return CARD_CYCLES.map(cycle => {
    const withdrawals = cycle.days.map(({ day, card }) => {
      const scheduled = ymd(y, m, day);
      return { card, scheduled, actual: onOrNextBusinessDay(scheduled) };
    });
    const first = withdrawals.map(w => w.actual).sort()[0]!;
    return { key: `${ymd(y, m, cycle.days[0]!.day)}`, label: cycle.label, deadline: previousBusinessDay(first), withdrawals };
  });
}

/** 期限が from 以降の回を、期限の早い順に count 件。 */
export function upcomingCycles(from: string, count: number): CardCycle[] {
  const [y0, m0] = parts(from);
  const list: CardCycle[] = [];
  for (let i = -1; list.length < count + 4 && i < 36; i += 1) {
    const y = y0 + Math.floor((m0 - 1 + i) / 12), m = ((m0 - 1 + i) % 12 + 12) % 12 + 1;
    list.push(...cyclesOfMonth(y, m));
  }
  return list.sort((a, b) => a.deadline.localeCompare(b.deadline)).filter(c => c.deadline >= from).slice(0, count);
}

/** 期限が to より前の回のうち、一番遅いもの（前回）。 */
export function previousCycle(to: string): CardCycle {
  const [y0, m0] = parts(to);
  const list: CardCycle[] = [];
  for (let i = -3; i <= 1; i += 1) {
    const y = y0 + Math.floor((m0 - 1 + i) / 12), m = ((m0 - 1 + i) % 12 + 12) % 12 + 1;
    list.push(...cyclesOfMonth(y, m));
  }
  return list.filter(c => c.deadline < to).sort((a, b) => b.deadline.localeCompare(a.deadline))[0]!;
}

/** Amazonの振込が銀行に入る見込みの日。 */
export function expectedArrival(requestedIso: string): string {
  return addBusinessDays(jstDate(requestedIso), PAYOUT_ARRIVAL_BUSINESS_DAYS);
}

/** 入る見込みの日から、どの回の振込額に入るか（期限がその日以降で一番早い回）。 */
export function cycleForArrival(arrival: string): CardCycle {
  return upcomingCycles(arrival, 1)[0]!;
}

const WEEK = ['日', '月', '火', '水', '木', '金', '土'];
/** 12/25（金） */
export function dayLabel(value: string): string {
  const [, m, d] = parts(value);
  return `${m}/${d}（${WEEK[weekday(value)]}）`;
}

/** 予定の日がずれた理由（なければ空）。 */
export function shiftReason(scheduled: string, actual: string): string {
  if (scheduled === actual) return '';
  const [, m, d] = parts(scheduled);
  if ((m === 12 && d === 31) || (m === 1 && d <= 3)) return '年末年始';
  const w = weekday(scheduled);
  if (w === 0 || w === 6) return `${d}日が${WEEK[w]}曜`;
  return `${d}日が祝日`;
}

/** 期限まであと何日（今日なら0、過ぎたらマイナス）。 */
export function daysUntil(today: string, deadline: string): number {
  return Math.round((utc(deadline).getTime() - utc(today).getTime()) / 86400000);
}
