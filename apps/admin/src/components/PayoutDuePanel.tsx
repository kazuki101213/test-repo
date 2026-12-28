import { STAFF_DISPLAY_NAMES, yen } from '@bussan/shared';
import { useState } from 'react';
import type { AmazonPayoutSummary } from '../api';
import { addDays, dayLabel as fullDayLabel, daysUntil, jstDate, previousCycle, upcomingCycles, type CardCycle } from '../cardDue';
import { COUNT_FROM, dueRows, type CardBill, type DueRow, type OwnerTransfer } from '../payoutDue';

// 2026-12-23 ユーザー指示：名前は「アルファベット＋名前」（AA 長部 一輝、OO 石嶋 俊紀）。
export function ownerLabel(owner: { code: string; name: string }): string {
  const known = STAFF_DISPLAY_NAMES[owner.code];
  if (known) return known;
  const name = owner.name.replace(/\s/g, '');
  return `${owner.code} ${name.slice(0, 2)} ${name.slice(2)}`.trim();
}

export type { CardBill, OwnerTransfer } from '../payoutDue';

// 2026-12-23 ユーザー指示：引き落としはPCでは1件1行（日付・カード名・金額）、スマホは2段（1行目に日付、2行目にカード名と金額）、ずれた理由は書かない、「PayPayカード」は「PayPay」と書く。
// スマホで名前の見出しを1行に収めるため、曜日のかっこは半角にする（2026-12-23）
const dayLabel = (value: string) => fullDayLabel(value).replace('（', '(').replace('）', ')');
const shortCard = (card: string) => card === 'PayPayカード' ? 'PayPay' : card;
/** 2026-12-23 ユーザー指示：アメックスの「口座振替のお知らせ」は引き落としの3日前に届く設定。金額が届くまでは届く日の目安を出す。 */
export const AMEX_NOTICE_DAYS_BEFORE = 3;
const monthDay = (value: string) => `${Number(value.slice(5, 7))}/${Number(value.slice(8, 10))}`;

function Withdrawals({ cycle, bills, today }: { cycle: CardCycle; bills: CardBill[]; today: string }) {
  return <>{cycle.withdrawals.map(w => {
    const bill = bills.find(b => b.card === w.card && b.date === w.actual);
    const notice = bill?.amount == null && w.card === 'アメックス' && today <= w.actual ? addDays(w.actual, -AMEX_NOTICE_DAYS_BEFORE) : null;
    return <div key={`${w.card}-${w.actual}`} className="payout-due-line"><span className="payout-due-day">{dayLabel(w.actual)}</span> <span className="payout-due-card">{shortCard(w.card)}{bill?.amount != null && <span className="payout-due-bill"> {yen(bill.amount)}</span>}{notice && <span className="payout-due-bill muted"> 金額は{monthDay(notice)}ごろ</span>}</span></div>;
  })}</>;
}

function Amount({ value }: { value: number }) {
  if (value < 0) return <span className="payout-due-amount payout-due-negative">−{yen(Math.abs(value))}</span>;
  return <span className={`payout-due-amount${value === 0 ? ' payout-due-zero' : ''}`}>{yen(value)}</span>;
}

/** 振込日と振込額の表（2026-12-23 ユーザー指示で案Bに決定。表の下の説明文は付けない。2026-12-26 毎週金曜の振込に変更）。 */
export default function PayoutDuePanel({ summary, transfers = [], bills = [] }: { summary: AmazonPayoutSummary; transfers?: OwnerTransfer[]; bills?: CardBill[] }) {
  const today = jstDate(new Date().toISOString());
  // 2026-12-26 毎週金曜の振込に変えたので、先の5回（約1か月分の引き落とし）を出す
  const upcoming = upcomingCycles(today, 5) as [CardCycle, ...CardCycle[]];
  // 2026-12-29 ユーザー指示：「前の回を見る」で、数え始め（COUNT_FROM）以降の前の回も出す
  const [showPast, setShowPast] = useState(false);
  const previous = previousCycle(upcoming[0].deadline);
  const past = upcomingCycles(COUNT_FROM, Math.ceil(daysUntil(COUNT_FROM, previous.deadline) / 7) + 2).filter(c => c.deadline < previous.deadline);
  const cycles = [...(showPast ? past : []), previous, ...upcoming];
  const list = dueRows(summary, cycles, transfers, today);
  const current = upcoming[0].key;
  // 表に出す期間（前回の振込日から最後の振込日まで）の受け取りを、日付の順に行として並べる。同じ日なら振込日の行の下。
  // 前の回を出しているときは、数え始め（12/1）からの受け取りを出す（12/2の振込済みが12/4の行の前に出るように）
  const first = showPast ? COUNT_FROM : list[0]!.cycle.deadline, last = list[list.length - 1]!.cycle.deadline;
  type Item = { kind: 'cycle'; date: string; row: DueRow } | { kind: 'transfer'; date: string; amount: number; n: number };
  const items: Item[] = [
    ...list.map(row => ({ kind: 'cycle' as const, date: row.cycle.deadline, row })),
    ...transfers.filter(t => t.date >= first && t.date <= last && t.amount > 0).map((t, n) => ({ kind: 'transfer' as const, date: t.date, amount: t.amount, n })),
  ].sort((a, b) => a.date.localeCompare(b.date) || (a.kind === b.kind ? 0 : a.kind === 'cycle' ? -1 : 1));
  return <section className="payout-due-table" aria-label="振込日ごとの振込額">
    <div className="scroll" tabIndex={0} role="region" aria-label="振込日ごとの振込額の表"><table>
      <thead><tr><th scope="col">振込日</th><th scope="col">カード引き落とし</th>
        {summary.owners.map(o => { const [code, ...rest] = ownerLabel(o).split(' '); return <th scope="col" className="num" key={o.code}><span className="payout-due-nw">{code}</span> <span className="payout-due-nw">{rest.join(' ')}</span></th>; })}</tr></thead>
      <tbody>{items.map(item => {
        // 2026-12-29 ユーザー指示：石嶋さんから受け取った振込は、緑の文字ではなく受け取った日の行として普通に足す（金額の計算はそのまま。受け取りはその振込の分として数える）
        if (item.kind === 'transfer') return <tr key={`t-${item.date}-${item.n}`}>
          <td>{dayLabel(item.date)}</td>
          <td className="payout-due-cards">振込済み</td>
          {summary.owners.map((o, index) => <td className="num" key={o.code}>{index === 0 ? <Amount value={item.amount} /> : <span className="muted">—</span>}</td>)}
        </tr>;
        const row = item.row;
        const isNow = row.cycle.key === current, future = row.cycle.deadline > upcoming[0].deadline;
        const left = daysUntil(today, row.cycle.deadline);
        return <tr key={row.cycle.key} className={isNow ? 'payout-due-now' : ''}>
          <td>{dayLabel(row.cycle.deadline)}{isNow && <div className="payout-due-left">{left > 0 ? `あと${left}日` : left === 0 ? '今日まで' : ''}</div>}</td>
          <td className="payout-due-cards"><Withdrawals cycle={row.cycle} bills={bills} today={today} /></td>
          {summary.owners.map(o => <td className="num" key={o.code}>
            {future && row.open === 0 ? <span className="muted">—</span> : <Amount value={row.amounts[o.code] ?? 0} />}
          </td>)}
        </tr>;
      })}</tbody>
    </table></div>
    {past.length > 0 && <button type="button" className="btn ghost payout-due-past" aria-expanded={showPast} onClick={() => setShowPast(v => !v)}>{showPast ? '前の回を閉じる' : '前の回を見る'}</button>}
  </section>;
}
