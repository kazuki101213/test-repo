import { bidDayLabel, bidWorkDays, bidDaysText, bidMonthLabel, bidMonthWeeks, bidSentLabel, bidWeekdaysText, firstBidMonth, getSupabase, weekdayOf, type BidCalendar } from '@bussan/shared';
import { useEffect, useRef, useState } from 'react';
import { deliveryErrorMessage } from '../errors';
import './bidDaysOff.css';

// 2026-12-29 ユーザー指示：入札を頼んでいる担当者（吉光さん）が、自分の「作業日」を1か月ごとに送る。
// 担当の曜日（月・水・金）は最初から作業日で、作業しない日だけ押して外し、下のボタンで1か月分をまとめて送る（1日押すたびに通知しない）。送ったあとも変更できる。
const same = (a: readonly string[], b: readonly string[]) => [...a].sort().join() === [...b].sort().join();

export default function BidDaysOff() {
  const [calendar, setCalendar] = useState<BidCalendar | null | undefined>(undefined);
  const [month, setMonth] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [revision, setRevision] = useState(0);
  const sending = useRef(false);

  useEffect(() => {
    let active = true;
    setError('');
    void getSupabase().rpc('my_bid_calendar').then(({ data, error: failure }) => {
      if (!active) return;
      if (failure) { setError(deliveryErrorMessage(failure)); return; }
      const next = data as BidCalendar | null;
      setCalendar(next);
      if (next) setMonth(current => next.months.some(row => row.month === current) ? current : firstBidMonth(next));
    });
    return () => { active = false; };
  }, [revision]);

  if (error && !calendar) return <p className="error" role="alert">{error} <button type="button" className="btn" onClick={() => setRevision(value => value + 1)}>再読み込み</button></p>;
  if (calendar === undefined) return <p role="status">読み込み中…</p>;
  const current = calendar?.months.find(row => row.month === month);
  if (!calendar || !current) return <p className="muted">入札の担当者向けの画面です。</p>;

  const days = drafts[month] ?? current.days;
  const changed = !same(days, current.days);
  const ready = changed || !current.sent_at;
  const label = bidMonthLabel(month);
  const mine = (day: string) => calendar.weekdays.includes(weekdayOf(day));

  function toggle(day: string) {
    setDone(''); setError('');
    setDrafts(value => ({ ...value, [month]: days.includes(day) ? days.filter(item => item !== day) : [...days, day] }));
  }
  async function send() {
    if (sending.current) return;
    sending.current = true; setBusy(true); setError(''); setDone('');
    const target = month;
    try {
      const { data, error: failure } = await getSupabase().rpc('save_my_bid_days_off', { p_month: target, p_days: [...days].sort() });
      if (failure) throw failure;
      setCalendar(data as BidCalendar);
      setDrafts(({ [target]: _sent, ...rest }) => rest);
      setDone(`${bidMonthLabel(target)}の作業日を送りました。`);
    } catch (cause) { setError(`送れませんでした。${deliveryErrorMessage(cause)}`); }
    finally { sending.current = false; setBusy(false); }
  }

  return <section className="card bid-days-off" aria-label="入札の作業日">
    <h2>入札の作業日</h2>
    <p>{bidWeekdaysText(calendar.weekdays)}は作業日になっています。作業しない日だけ押して外し、下のボタンで送ってください。送ったあとも変更できます。</p>
    <div className="bid-days-off-months" role="group" aria-label="月の切り替え">
      {calendar.months.map(row => <button type="button" key={row.month} className="btn" aria-pressed={row.month === month} disabled={busy}
        onClick={() => { setMonth(row.month); setDone(''); setError(''); }}>
        <strong>{bidMonthLabel(row.month)}</strong><small>{!row.sent_at ? '未送信' : same(drafts[row.month] ?? row.days, row.days) ? '送信済み' : '変更あり'}</small>
      </button>)}
    </div>
    <table className="bid-days-off-calendar" aria-label={`${label}のカレンダー`}>
      <thead><tr>{[...'日月火水木金土'].map(day => <th scope="col" key={day}>{day}</th>)}</tr></thead>
      <tbody>{bidMonthWeeks(month).map((week, index) => <tr key={index}>{week.map((day, cell) => <td key={cell}>
        {day && (mine(day)
          ? <button type="button" aria-pressed={!days.includes(day)} aria-label={`${label}${bidDayLabel(day)}${days.includes(day) ? '作業なし' : '作業日'}`}
              disabled={busy || day < calendar.today} onClick={() => toggle(day)}>
              <span>{Number(day.slice(8, 10))}</span><small>{days.includes(day) ? '作業なし' : '作業日'}</small>
            </button>
          : <span className="bid-days-off-other">{Number(day.slice(8, 10))}</span>)}
      </td>)}</tr>)}</tbody>
    </table>
    <p className="bid-days-off-summary"><strong>{label}の作業日：</strong>{bidWorkDays(month, calendar.weekdays, days).length}日<br /><strong>作業しない日：</strong>{bidDaysText(days)}</p>
    <button type="button" className="btn primary bid-days-off-send" disabled={busy || !ready} onClick={() => void send()}>
      {busy ? '送信中…' : !ready ? '送信済み' : current.sent_at ? '変更を送る' : `${label}の作業日を送る`}
    </button>
    {error && <p className="error" role="alert">{error}</p>}
    {done ? <p className="bid-days-off-done" role="status">{done}</p>
      : current.sent_at && <p className="muted">{bidSentLabel(current.sent_at)}に送信済み{changed && '（変更はまだ送っていません）'}</p>}
  </section>;
}
