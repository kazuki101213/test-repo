import { bidDaysText, bidMonthLabel, bidSentLabel, bidWeekdaysText, getSupabase, staffDisplayName, type BidCalendar } from '@bussan/shared';
import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../errorMessage';
import { adminTaskNotice } from '../taskNotice';

// 2026-12-29 ユーザー指示：ヤフオク入札を頼んでいる担当者（吉光さん）が納品アプリで送った「できない日」を、月ごとに出す（管理者だけ）。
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
  if (error) return <section className="card" style={{ marginTop: 16 }}><h3>入札できない日</h3><div className="error" role="alert">{error}</div></section>;
  if (!people.length) return null;
  return <section className="card bid-days-off-card" style={{ marginTop: 16 }} aria-label="入札できない日" ref={card}>
    <h3>入札できない日</h3>
    {people.map(person => <div key={person.staff_id}>
      <p className="muted">{staffDisplayName(person.staff_name)}（{bidWeekdaysText(person.weekdays)}の担当）</p>
      <table><tbody>{person.months.map(row => <tr key={row.month}>
        <th scope="row">{bidMonthLabel(row.month)}</th>
        <td>{row.sent_at ? <>{bidDaysText(row.days)}<span className="muted">（{bidSentLabel(row.sent_at)}）</span></> : <span className="muted">まだ届いていません</span>}</td>
      </tr>)}</tbody></table>
    </div>)}
  </section>;
}
