import { bidDayLabel, bidDaysText, bidMonthDays, bidMonthLabel, bidMonthWeeks, bidRecorded, bidSentLabel, bidWeekdaysText, firstBidMonth, getSupabase, staffDisplayName, weekdayOf, type BidCalendar } from '@bussan/shared';
import { useEffect, useRef, useState } from 'react';
import { deliveryErrorMessage } from '../errors';
import './bidDaysOff.css';

// 2026-12-29 ユーザー指示：入札を頼んでいる担当者（吉光さん）が、自分の「作業日」を1か月ごとに送る。
// 担当の曜日（月・水・金）は最初から作業日で、作業しない日だけ押して外し、下のボタンで1か月分をまとめて送る（1日押すたびに通知しない）。送ったあとも変更できる。
// 2026-12-30 ユーザー指示：請求書で選んだ「実際に作業した日」は、この画面にも入る。決まった日はここでは変えられない（請求書で直す）。
const same = (a: readonly string[], b: readonly string[]) => [...a].sort().join() === [...b].sort().join();

// 2026-12-30 ユーザー指示：管理者も見られる。管理者は担当者の作業日を見るだけで、ここからは送れない（自分の分として送ってしまわないように）。
export default function BidDaysOff({ admin = false }: { admin?: boolean }) {
  const [people, setPeople] = useState<BidCalendar[]>([]);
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
    void getSupabase().rpc(admin ? 'bid_days_off_overview' : 'my_bid_calendar').then(({ data, error: failure }) => {
      if (!active) return;
      if (failure) { setError(deliveryErrorMessage(failure)); return; }
      if (admin) setPeople((data ?? []) as BidCalendar[]);
      const next = (admin ? (data as BidCalendar[] | null)?.[0] ?? null : data) as BidCalendar | null;
      setCalendar(next);
      if (next) setMonth(current => next.months.some(row => row.month === current) ? current : firstBidMonth(next));
    });
    return () => { active = false; };
  }, [revision, admin]);

  if (error && !calendar) return <p className="error" role="alert">{error} <button type="button" className="btn" onClick={() => setRevision(value => value + 1)}>再読み込み</button></p>;
  if (calendar === undefined) return <p role="status">読み込み中…</p>;
  const current = calendar?.months.find(row => row.month === month);
  if (!calendar || !current) return <p className="muted">{admin ? '入札の担当者がいません。' : '入札の担当者向けの画面です。'}</p>;

  const days = drafts[month] ?? current.days;
  const changed = !same(days, current.days);
  const ready = changed || !current.sent_at;
  const label = bidMonthLabel(month);
  const recorded = (day: string) => bidRecorded(current, day);
  const mine = (day: string) => current.worked?.includes(day) || (calendar.weekdays.includes(weekdayOf(day)) && (!calendar.started_on || day >= calendar.started_on));
  const shown = bidMonthDays(current, calendar.weekdays, calendar.started_on, days);
  // 全部の日が「実際に作業した日」で決まった月は、見るだけ。
  const closed = (row: typeof current) => !!row.worked && bidMonthWeeks(row.month).flat().every(day => day === null || day <= (row.recorded_through ?? ''));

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

  return <section className={`card bid-days-off${admin ? ' bid-days-off-admin' : ''}`} aria-label="入札作業日">
    <h2>入札作業日</h2>
    {admin && (people.length > 1
      ? <label className="bid-days-off-person">担当者<select value={calendar.staff_id} onChange={event => { const next = people.find(row => row.staff_id === event.target.value); if (next) setCalendar(next); }}>
          {people.map(row => <option key={row.staff_id} value={row.staff_id}>{staffDisplayName(row.staff_name)}</option>)}</select></label>
      : <p className="bid-days-off-person"><strong>{staffDisplayName(calendar.staff_name)}</strong> さんの作業日</p>)}
    {admin ? <p>管理者は見るだけの画面です。実際に作業した日は「請求書・領収書」の画面で直せます。</p>
      : closed(current)
      ? <p>{label}は、実際に作業した日が決まっています。直すときは「請求書・領収書」の画面で選び直してください。</p>
      : <p>{bidWeekdaysText(calendar.weekdays)}は作業日になっています。作業しない日だけ押して外し、下のボタンで送ってください。送ったあとも変更できます。</p>}
    <div className="bid-days-off-months" role="group" aria-label="月の切り替え">
      {calendar.months.map(row => <button type="button" key={row.month} className="btn" aria-pressed={row.month === month} disabled={busy}
        onClick={() => { setMonth(row.month); setDone(''); setError(''); }}>
        <strong>{bidMonthLabel(row.month)}</strong><small>{closed(row) ? '記録済み' : !row.sent_at ? '未送信' : same(drafts[row.month] ?? row.days, row.days) ? '送信済み' : '変更あり'}</small>
      </button>)}
    </div>
    <table className="bid-days-off-calendar" aria-label={`${label}のカレンダー`}>
      <thead><tr>{[...'日月火水木金土'].map(day => <th scope="col" key={day}>{day}</th>)}</tr></thead>
      <tbody>{bidMonthWeeks(month).map((week, index) => <tr key={index}>{week.map((day, cell) => <td key={cell}>
        {day && (mine(day)
          ? <button type="button" aria-pressed={shown.work.includes(day)} aria-label={`${label}${bidDayLabel(day)}${shown.work.includes(day) ? '作業日' : '作業なし'}`}
              disabled={admin || busy || day < calendar.today || recorded(day)} onClick={() => toggle(day)}>
              <span>{Number(day.slice(8, 10))}</span><small>{shown.work.includes(day) ? '作業日' : '作業なし'}</small>
            </button>
          : <span className="bid-days-off-other">{Number(day.slice(8, 10))}</span>)}
      </td>)}</tr>)}</tbody>
    </table>
    <p className="bid-days-off-summary"><strong>{label}の作業日：</strong>{shown.work.length}日<br /><strong>作業しない日：</strong>{bidDaysText(shown.off)}</p>
    {!admin && !closed(current) && <button type="button" className="btn primary bid-days-off-send" disabled={busy || !ready} onClick={() => void send()}>
      {busy ? '送信中…' : !ready ? '送信済み' : current.sent_at ? '変更を送る' : `${label}の作業日を送る`}
    </button>}
    {error && <p className="error" role="alert">{error}</p>}
    {done ? <p className="bid-days-off-done" role="status">{done}</p>
      : current.sent_at && !closed(current) && <p className="muted">{bidSentLabel(current.sent_at)}に送信済み{changed && '（変更はまだ送っていません）'}</p>}
  </section>;
}
