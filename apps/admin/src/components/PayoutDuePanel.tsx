import { STAFF_DISPLAY_NAMES, yen } from '@bussan/shared';
import type { AmazonPayoutSummary } from '../api';
import { dayLabel as fullDayLabel, daysUntil, jstDate, previousCycle, upcomingCycles, type CardCycle } from '../cardDue';
import { dueRows, type CardBill, type OwnerTransfer } from '../payoutDue';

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

function Withdrawals({ cycle, bills }: { cycle: CardCycle; bills: CardBill[] }) {
  return <>{cycle.withdrawals.map(w => {
    const bill = bills.find(b => b.card === w.card && b.date === w.actual);
    return <div key={w.card} className="payout-due-line"><span className="payout-due-day">{dayLabel(w.actual)}</span> <span className="payout-due-card">{shortCard(w.card)}{bill && <span className="payout-due-bill"> {bill.amount == null ? '未確定' : yen(bill.amount)}</span>}</span></div>;
  })}</>;
}

function Amount({ value }: { value: number }) {
  if (value < 0) return <span className="payout-due-amount payout-due-negative">−{yen(Math.abs(value))}</span>;
  return <span className={`payout-due-amount${value === 0 ? ' payout-due-zero' : ''}`}>{yen(value)}</span>;
}

/** 着金期限と振込額の表（2026-12-23 ユーザー指示で案Bに決定。表の下の説明文は付けない）。 */
export default function PayoutDuePanel({ summary, transfers = [], bills = [] }: { summary: AmazonPayoutSummary; transfers?: OwnerTransfer[]; bills?: CardBill[] }) {
  const today = jstDate(new Date().toISOString());
  const upcoming = upcomingCycles(today, 3) as [CardCycle, ...CardCycle[]];
  const cycles = [previousCycle(upcoming[0].deadline), ...upcoming];
  const list = dueRows(summary, cycles, transfers);
  const current = upcoming[0].key;
  return <section className="payout-due-table" aria-label="引き落とし日ごとの振込額">
    <div className="scroll" tabIndex={0} role="region" aria-label="引き落とし日ごとの振込額の表"><table>
      <thead><tr><th scope="col">着金期限</th><th scope="col">カード引き落とし</th>
        {summary.owners.map(o => { const [code, ...rest] = ownerLabel(o).split(' '); return <th scope="col" className="num" key={o.code}><span className="payout-due-nw">{code}</span> <span className="payout-due-nw">{rest.join(' ')}</span></th>; })}</tr></thead>
      <tbody>{list.map(row => {
        const isNow = row.cycle.key === current, future = row.cycle.deadline > upcoming[0].deadline;
        const left = daysUntil(today, row.cycle.deadline);
        return <tr key={row.cycle.key} className={isNow ? 'payout-due-now' : ''}>
          <td>{dayLabel(row.cycle.deadline)}{isNow && <div className="payout-due-left">{left > 0 ? `あと${left}日` : left === 0 ? '今日まで' : ''}</div>}</td>
          <td className="payout-due-cards"><Withdrawals cycle={row.cycle} bills={bills} /></td>
          {summary.owners.map(o => <td className="num" key={o.code}>
            {future && row.open === 0 ? <span className="muted">—</span> : <Amount value={row.amounts[o.code] ?? 0} />}
          </td>)}
        </tr>;
      })}</tbody>
    </table></div>
  </section>;
}
