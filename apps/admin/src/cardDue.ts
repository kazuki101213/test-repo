// 2026-12-23 ユーザー指示：カードの引き落とし日の前の営業日までに、Amazonの売上を誰にいくら振り込むかをすぐ出す。
// 日付はすべて日本時間の 'YYYY-MM-DD' の文字列で扱う。

/** 引き落とし日（毎月）。どの振込の行に出すかは weeklyCycle で決める。 */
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
  /** 振込日（毎週金曜。休みなら前の営業日。TRANSFER_DAY_CHANGES にある週はその日） */
  deadline: string;
  withdrawals: { card: string; scheduled: string; actual: string }[];
}

/**
 * 2026-12-26 ユーザー指示：振込は毎週金曜日。カードの引き落としは、その日より前の一番近い金曜の振込の行に出す。
 * 金曜が銀行の休み（祝日・年末年始）なら、その前の営業日を振込日にする。
 */
export const TRANSFER_WEEKDAY = 5;

/**
 * ユーザーが1回だけ変えた振込日（その週の金曜 → 実際の振込日）。前後の週の振込日を越えない日にする。
 * 2026-12-29 ユーザー指示：12/30(水)の振込日を1/4(月)にする。年末年始・祝日の決まりは変えない。
 */
export const TRANSFER_DAY_CHANGES: Readonly<Record<string, string>> = { '2027-01-01': '2027-01-04' };

/** その日か、それより前の一番近い金曜。 */
const fridayOnOrBefore = (value: string) => addDays(value, -((weekday(value) - TRANSFER_WEEKDAY + 7) % 7));
/** 決まりどおりの、その週の振込日（金曜。休みなら前の営業日）。 */
const regularTransferDayOf = (friday: string) => isBusinessDay(friday) ? friday : previousBusinessDay(friday);

/** after より後で upTo まで（after < 引き落とし日 <= upTo）のカードの引き落とし。日付の早い順。 */
function withdrawalsBetween(after: string, upTo: string): CardCycle['withdrawals'] {
  const [y0, m0] = parts(after), [y1, m1] = parts(upTo);
  const list: CardCycle['withdrawals'] = [];
  // 休みで翌月にずれる引き落としもあるので、1か月前から見る
  for (let i = -1; i <= (y1 - y0) * 12 + (m1 - m0); i += 1) {
    const y = y0 + Math.floor((m0 - 1 + i) / 12), m = ((m0 - 1 + i) % 12 + 12) % 12 + 1;
    for (const cycle of CARD_CYCLES) for (const { day, card } of cycle.days) {
      const scheduled = ymd(y, m, day), actual = onOrNextBusinessDay(scheduled);
      if (actual > after && actual <= upTo) list.push({ card, scheduled, actual });
    }
  }
  return list.sort((a, b) => a.actual.localeCompare(b.actual) || a.scheduled.localeCompare(b.scheduled));
}

/**
 * 金曜 friday の週の回。次の週の振込日までに引き落とされるカードを持つ。
 * 振込日を1回だけ変えた週も、カードの引き落としは決まりどおりの振込日で分ける（1/4のセゾンは、1/4に変えた行に出したままにする）。
 */
function weeklyCycle(friday: string): CardCycle {
  const deadline = TRANSFER_DAY_CHANGES[friday] ?? regularTransferDayOf(friday);
  return { key: friday, label: '金曜', deadline, withdrawals: withdrawalsBetween(regularTransferDayOf(friday), regularTransferDayOf(addDays(friday, 7))) };
}

/** 振込日が from 以降の回を、早い順に count 件。 */
export function upcomingCycles(from: string, count: number): CardCycle[] {
  const list: CardCycle[] = [];
  for (let friday = fridayOnOrBefore(from); list.length < count; friday = addDays(friday, 7)) {
    const cycle = weeklyCycle(friday);
    if (cycle.deadline >= from) list.push(cycle);
  }
  return list;
}

/** 振込日が to より前の回のうち、一番遅いもの（前回）。 */
export function previousCycle(to: string): CardCycle {
  for (let friday = addDays(fridayOnOrBefore(to), 7); ; friday = addDays(friday, -7)) {
    const cycle = weeklyCycle(friday);
    if (cycle.deadline < to) return cycle;
  }
}

/** Amazonの振込が銀行に入る見込みの日。 */
export function expectedArrival(requestedIso: string): string {
  return addBusinessDays(jstDate(requestedIso), PAYOUT_ARRIVAL_BUSINESS_DAYS);
}

/** 入る見込みの日から、どの回の振込額に入るか（振込日がその日以降で一番早い回）。 */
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
