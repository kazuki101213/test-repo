import { bidDaysText, bidWorkDays, bidMonthLabel, bidSentLabel, getSupabase, staffDisplayName, type BidCalendar } from '@bussan/shared';
import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../errorMessage';
import { adminTaskNotice } from '../taskNotice';

// 2026-12-29 ユーザー指示：ヤフオク入札を頼んでいる担当者（吉光さん）が納品アプリで送った「作業日」を、今月と来月の2か月分だけ出す（管理者だけ）。
// 担当の曜日なのに作業しない日は、長部が入札する日なので赤く目立たせる。
// 担当者のいないアプリ（お二人のアプリなど）や、まだ関数のないDBでは何も出さない。
export default function BidDaysOffCard() {
  const [people, setPeople] = useState<BidCalendar[]>([]);
  const [error, setError] = useState('');
  const card = useRef<HTMLElement>(null);
  const noticeHandled = useRef(false);
  useEffect(() => {
    let active = true;
    void getSupabase().rpc('bid_days_off_overview').then(({ data, error: failure }) => {
      if (!active) return;
      if (failure) { if (failure.code !== 'PGRST202') setError(errorMessage(failure)); return; }
      setPeople((data ?? []) as BidCalendar[]);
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
    {people.map(person => <div key={person.staff_id}>
      {/* 担当者が1人のときは名前を出さない（2026-12-29 ユーザー指示）。 */}
      {people.length > 1 && <p className="dashboard-scope-legend">{staffDisplayName(person.staff_name)}</p>}
      <table>
        <thead><tr><th scope="col">月</th><th scope="col">作業日</th><th scope="col">作業しない日</th></tr></thead>
        <tbody>{person.months.map(row => {
          const work = bidWorkDays(row.month, person.weekdays, row.days);
          return <tr key={row.month}>
            <th scope="row">{bidMonthLabel(row.month)}</th>
            {row.sent_at ? <>
              <td>{work.map(day => Number(day.slice(8, 10))).join('・')}日<span className="bid-day-text">（計{work.length}日）</span></td>
              <td>{row.days.length ? <span className="bid-off-mark">{bidDaysText(row.days).split(/(?<=、)/).map(text => <span className="bid-day-text" key={text}>{text}</span>)}</span> : 'なし'}<span className="sub bid-sent-at">{bidSentLabel(row.sent_at)}に届きました</span></td>
            </> : <td colSpan={2} className="sub">まだ届いていません</td>}
          </tr>;
        })}</tbody>
      </table>
    </div>)}
  </section>;
}
