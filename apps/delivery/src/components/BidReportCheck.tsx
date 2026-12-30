import { useEffect, useState } from 'react';
import { getSupabase } from '@bussan/shared';

// 2026-12-28 ユーザー指示：入札を頼んでいる担当者が公式LINEに送った「入札開始」「入札終了」と、請求書でチェックした入札作業日を照らし合わせる（管理者の確認画面だけ）。
// 数え方：「入札開始」を送った日（日本時間）を入札した日とする。「入札終了」は数えず、そろっているかのチェックだけ。
// 記録は 2026-12-29 から（それより前の日は照合しない）。
export const BID_LOG_START = '2026-12-29';
type Day = { day: string; started: boolean; ended: boolean };
const short = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

export function compareBidDays(checked: string[], reported: Day[], today: string) {
  const inRange = (date: string) => date >= BID_LOG_START && date <= today;
  const reportedSet = new Set(reported.map(row => row.day));
  const checkedSet = new Set(checked);
  return {
    // 今日の分は、まだ連絡が来ていないだけかもしれないので、日が変わるまで出さない（2026-12-30）。
    missing: [...checkedSet].filter(date => inRange(date) && date < today && !reportedSet.has(date)).sort(),
    unclaimed: reported.filter(row => inRange(row.day) && !checkedSet.has(row.day)).map(row => row.day),
    noEnd: reported.filter(row => inRange(row.day) && !row.ended).map(row => row.day),
    counted: reported.filter(row => inRange(row.day)).length,
  };
}

export default function BidReportCheck({ staffId, month, checked, today }: { staffId: string; month: string; checked: string[]; today: string }) {
  const [days, setDays] = useState<Day[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setDays(null); setError('');
    void getSupabase().rpc('staff_bid_report_days', { p_staff: staffId, p_month: month }).then(({ data, error: failure }) => {
      if (!active) return;
      if (failure) setError('公式LINEの入札の連絡を読み込めませんでした。');
      else setDays((data ?? []) as Day[]);
    });
    return () => { active = false; };
  }, [staffId, month]);
  if (`${month}-31` < BID_LOG_START) return null;
  if (error) return <p className="error" role="alert">{error}</p>;
  if (!days) return <p className="invoice-bid-check" role="status">公式LINEの入札の連絡を確認中…</p>;
  const result = compareBidDays(checked, days, today);
  const ok = !result.missing.length && !result.unclaimed.length && !result.noEnd.length;
  return <div className="invoice-bid-check" role="status">
    <p><strong>公式LINEの入札の連絡</strong>（「入札開始」を送った日：{result.counted}日。{short(BID_LOG_START)}から記録）</p>
    {ok && <p>✅ チェックした日と、連絡のあった日はすべて一致</p>}
    {result.missing.length > 0 && <p className="error">⚠️ 連絡のない日：{result.missing.map(short).join('、')}</p>}
    {result.unclaimed.length > 0 && <p>ℹ️ 連絡はあるのにチェックしていない日：{result.unclaimed.map(short).join('、')}</p>}
    {result.noEnd.length > 0 && <p>⚠️ 「入札終了」の連絡がない日：{result.noEnd.map(short).join('、')}（入札日には数えています）</p>}
  </div>;
}
