import { bidMonthLabel, bidOwnerDays, bidSentLabel, bidWorkDays, getSupabase, staffDisplayName, type BidOverview } from '@bussan/shared';
import { Fragment, useEffect, useRef, useState } from 'react';
import { errorMessage } from '../errorMessage';
import { adminTaskNotice } from '../taskNotice';

// 2026-12-29 ユーザー指示：ヤフオク入札を頼んでいる担当者（吉光さん）が納品アプリで送った「作業日」を、今月と来月の2か月分だけ出す（管理者だけ）。
// 列の見出しは人の名前にし、日にちに曜日は付けない（同日のユーザー指示）。長部の列には、毎週の日曜日と、担当者が作業しない日を日付の順に出す。
// 担当者のいないアプリ（お二人のアプリなど）や、まだ関数のないDBでは何も出さない。
// 曜日なしの日にち。例「6・15日」。半分ずつのかたまりにし、1行に入らない幅では、ちょうど半分で2行に分かれる（2026-12-29 ユーザー指示）。
// 長部の列は幅が狭いので、8日以上になる月だけ3日ずつに分ける。
function DayNumbers({ days, narrow = false }: { days: readonly string[]; narrow?: boolean }) {
  if (!days.length) return <>なし</>;
  const size = narrow && days.length > 7 ? 3 : Math.ceil(days.length / 2);
  const parts = Array.from({ length: Math.ceil(days.length / size) }, (_, n) => days.slice(n * size, (n + 1) * size));
  return <span className="bid-day-line">{parts.map((part, side) => <span className="bid-day-half" key={part[0]}>
    {part.map((day, n) => <Fragment key={day}>{Number(day.slice(8, 10))}{side * size + n < days.length - 1 ? <span className="bid-dot">・</span> : '日'}</Fragment>)}
  </span>)}</span>;
}

export default function BidDaysOffCard() {
  const [people, setPeople] = useState<BidOverview[]>([]);
  const [error, setError] = useState('');
  const card = useRef<HTMLElement>(null);
  const noticeHandled = useRef(false);
  useEffect(() => {
    let active = true;
    void getSupabase().rpc('bid_days_off_overview').then(({ data, error: failure }) => {
      if (!active) return;
      if (failure) { if (failure.code !== 'PGRST202') setError(errorMessage(failure)); return; }
      setPeople((data ?? []) as BidOverview[]);
    });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (noticeHandled.current || !people.length || adminTaskNotice()?.kind !== 'bid_days_off') return;
    noticeHandled.current = true;
    card.current?.scrollIntoView({ block: 'center' });
  }, [people]);
  if (error) return <section className="card" style={{ marginTop: 16 }}><h3>入札作業日</h3><div className="error" role="alert">{error}</div></section>;
  if (!people.length) return null;
  return <section className="card bid-days-off-card" style={{ marginTop: 16 }} aria-label="入札作業日" ref={card}>
    <h3>入札作業日</h3>
    {people.map(person => <table key={person.staff_id}>
      <thead><tr><th scope="col">月</th><th scope="col">{staffDisplayName(person.staff_name)}</th><th scope="col">{staffDisplayName(person.owner?.name)}</th></tr></thead>
      <tbody>{person.months.map(row => {
        const work = bidWorkDays(row.month, person.weekdays, row.days);
        return <tr key={row.month}>
          <th scope="row">{bidMonthLabel(row.month)}</th>
          <td>{row.sent_at ? <>
            <DayNumbers days={work} />
            <span className="bid-day-count">計{work.length}日</span>
            <span className="sub bid-sent-at">{bidSentLabel(row.sent_at)}に届きました</span>
          </> : <span className="sub">まだ届いていません</span>}</td>
          <td><DayNumbers narrow days={bidOwnerDays(row.month, person.owner?.weekdays ?? [], row.days)} /></td>
        </tr>;
      })}</tbody>
    </table>)}
  </section>;
}
