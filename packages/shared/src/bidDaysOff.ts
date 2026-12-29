// 2026-12-29：ヤフオク入札の「できない日」（納品アプリで担当者が1か月ごとに送り、管理アプリで見る）。
export type BidMonth = { month: string; days: string[]; sent_at: string | null };
export type BidCalendar = { staff_id: string; staff_name: string; today: string; weekdays: number[]; months: BidMonth[] };

const WEEKDAYS = '日月火水木金土';
// 日付だけの文字（YYYY-MM-DD）を、見ている端末の時間帯に関係なく曜日にする。
export const weekdayOf = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
export const bidDayLabel = (day: string) => `${Number(day.slice(8, 10))}日（${WEEKDAYS[weekdayOf(day)]}）`;
export const bidDaysText = (days: readonly string[]) => days.length ? [...days].sort().map(bidDayLabel).join('、') : 'なし';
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
  const open = calendar.months.filter(row => bidMonthWeeks(row.month).flat().some(day => day !== null && day >= calendar.today && calendar.weekdays.includes(weekdayOf(day))));
  // 月末が近いとき（20日から）は、今月分より来月分を先に出す。
  const late = Number(calendar.today.slice(8, 10)) >= 20 && open.length > 1 && open[0]?.month === calendar.today.slice(0, 7);
  const candidates = late ? open.slice(1) : open;
  return (candidates.find(row => !row.sent_at) ?? candidates[0] ?? calendar.months[0])?.month ?? '';
}
