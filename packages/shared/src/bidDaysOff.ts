// 2026-12-29：ヤフオク入札の「作業日」（納品アプリで担当者が1か月ごとに送り、管理アプリで見る）。
// 担当の曜日は最初から全部が作業日。days に入るのは、担当の曜日のうち「作業しない日」だけ。
// 2026-12-30：worked＝実際に作業した日（請求書で選んだ日。まだなければ null）、recorded_through＝その日までは実際の日で数える。started_on＝入札を任せ始めた日。
export type BidMonth = { month: string; days: string[]; sent_at: string | null; worked?: string[] | null; recorded_through?: string | null };
export type BidCalendar = { staff_id: string; staff_name: string; today: string; weekdays: number[]; started_on?: string | null; months: BidMonth[] };
// 管理アプリの一覧。owner は、担当者が作業しない日に入札する人（長部）。
export type BidOverview = BidCalendar & { owner: { name: string; weekdays: number[] } | null };

const WEEKDAYS = '日月火水木金土';
// 日付だけの文字（YYYY-MM-DD）を、見ている端末の時間帯に関係なく曜日にする。
export const weekdayOf = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
export const bidDayLabel = (day: string) => `${Number(day.slice(8, 10))}日（${WEEKDAYS[weekdayOf(day)]}）`;
export const bidDaysText = (days: readonly string[]) => days.length ? [...days].sort().map(bidDayLabel).join('、') : 'なし';
// その月の作業日（担当の曜日から、作業しない日を除いたもの）。
export const bidWorkDays = (month: string, weekdays: readonly number[], off: readonly string[]) =>
  bidMonthWeeks(month).flat().filter((day): day is string => day !== null && weekdays.includes(weekdayOf(day)) && !off.includes(day));
// 長部が入札する日（担当者が作業しない日と、weekdays で渡した長部の担当の曜日）。
export const bidOwnerDays = (month: string, weekdays: readonly number[], off: readonly string[]) => [...new Set([...bidWorkDays(month, weekdays, []), ...off])].sort();
// その日が「実際に作業した日」で決まっているか（請求書で選んだ日と、記録が済んだ日まで）。決まっていない日は予定で見る。
export const bidRecorded = (row: BidMonth, day: string) => !!row.worked && (row.worked.includes(day) || (!!row.recorded_through && day <= row.recorded_through));
// その月の作業日と作業しない日。実際の日が決まっている日は実際の日、これからの日は予定（off＝作業しない日）。任せ始める前の日は入れない。
export function bidMonthDays(row: BidMonth, weekdays: readonly number[], startedOn: string | null | undefined, off: readonly string[] = row.days) {
  const assigned = bidWorkDays(row.month, weekdays, []).filter(day => !startedOn || day >= startedOn);
  const works = (day: string) => bidRecorded(row, day) ? !!row.worked?.includes(day) : !off.includes(day);
  return { work: [...new Set([...assigned.filter(works), ...(row.worked ?? [])])].sort(), off: assigned.filter(day => !works(day)) };
}
export const bidMonthLabel = (month: string) => `${Number(month.slice(5, 7))}月`;
export const bidWeekdaysText = (weekdays: readonly number[]) => [...weekdays].sort((a, b) => (a || 7) - (b || 7)).map(day => WEEKDAYS[day]).join('・');
export function bidSentLabel(at: string): string {
  const part = Object.fromEntries(new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: false, hourCycle: 'h23' })
    .formatToParts(new Date(at)).map(item => [item.type, item.value]));
  return `${part.month}/${part.day} ${part.hour}:${part.minute}`;
}
// カレンダーの週ごとの並び（日曜始まり。前後の月のマスは null）。
export function bidMonthWeeks(month: string): (string | null)[][] {
  const year = Number(month.slice(0, 4)), number = Number(month.slice(5, 7));
  const count = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const cells: (string | null)[] = Array.from({ length: weekdayOf(`${month}-01`) }, () => null);
  for (let day = 1; day <= count; day++) cells.push(`${month}-${String(day).padStart(2, '0')}`);
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, week) => cells.slice(week * 7, week * 7 + 7));
}
// 最初に開く月：まだ送っていない、入力できる日が残っている月のうち、いちばん早い月。全部送ってあれば今月。
export function firstBidMonth(calendar: BidCalendar): string {
  const open = calendar.months.filter(row => bidMonthWeeks(row.month).flat().some(day => day !== null && day >= calendar.today && !bidRecorded(row, day) && calendar.weekdays.includes(weekdayOf(day))));
  // 月末が近いとき（20日から）は、今月分より来月分を先に出す。
  const late = Number(calendar.today.slice(8, 10)) >= 20 && open.length > 1 && open[0]?.month === calendar.today.slice(0, 7);
  const candidates = late ? open.slice(1) : open;
  return (candidates.find(row => !row.sent_at) ?? candidates[0] ?? calendar.months[0])?.month ?? '';
}
