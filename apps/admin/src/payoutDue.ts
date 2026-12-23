// 2026-12-23 着金期限ごとの振込額（ダッシュボード「Amazonペイメント」の表）。画面から切り離して試せるようにした計算。
import { cycleForArrival, expectedArrival, type CardCycle } from './cardDue';

/** 石嶋さんから長部さんへの振込（Amazon2の振込を送ってもらった分）。 */
export interface OwnerTransfer { date: string; amount: number }
/** カード会社のメールで分かった請求額（カード会社ごと・引き落とし日ごとの合計）。 */
export interface CardBill { card: string; date: string; amount: number | null }
// api.ts の AmazonPayoutSummary のうち、ここで使う形だけ（テストで api.ts を読まずに済むように）。
interface PayoutLine { owner_code: string | null; amount: number | null }
interface AmazonPayout { group_end: string | null; fund_transfer_date: string | null; fund_transfer_status: string | null; total: number | null; lines: PayoutLine[] }
interface AmazonPayoutSummary { owners: { code: string; name: string }[]; payouts: AmazonPayout[] }
export interface DueRow { cycle: CardCycle; amounts: Record<string, number>; open: number }

/** 石嶋さんから送ってもらう流れが始まった日（11/28申請の振込が12/2に入り、その日に送ってもらったのが最初）。これより前に入った振込は数えない。 */
export const COUNT_FROM = '2026-12-01';
/** 振込手数料などで、受け取った額がAmazonの振込より少し少なくても、その回は受け取り済みとみなす。 */
export const FEE_TOLERANCE = 1000;

const requestedAt = (payout: AmazonPayout) => payout.group_end ?? payout.fund_transfer_date;

/**
 * 振込ごとに、銀行に入る見込みの日から回を決めて、人ごとに足す。
 * 受け取った額は、古い振込から順に引く（まとめて送ってもらっても、分けて送ってもらっても合う）。
 * 引くときは、表の左の人（AA）の分から先に引く。
 */
export function dueRows(summary: AmazonPayoutSummary, cycles: CardCycle[], transfers: OwnerTransfer[]): DueRow[] {
  const rows = new Map(cycles.map(cycle => [cycle.key, { cycle, amounts: Object.fromEntries(summary.owners.map(o => [o.code, 0])), open: 0 } as DueRow]));
  let credit = transfers.reduce((sum, t) => sum + Math.max(0, t.amount), 0);
  const payouts = summary.payouts.flatMap(payout => {
    const at = requestedAt(payout);
    // カードからの引き落とし（マイナス）と、銀行への振込に失敗した回（次の振込に足し戻される）は入れない。
    if (!at || (payout.total ?? 0) <= 0 || payout.fund_transfer_status === 'Failed') return [];
    const arrival = expectedArrival(at);
    return arrival >= COUNT_FROM ? [{ payout, arrival }] : [];
  }).sort((a, b) => a.arrival.localeCompare(b.arrival) || String(requestedAt(a.payout)).localeCompare(String(requestedAt(b.payout))));
  for (const { payout, arrival } of payouts) {
    const total = payout.total ?? 0;
    const byOwner: Record<string, number> = {};
    for (const line of payout.lines) if (line.owner_code) byOwner[line.owner_code] = (byOwner[line.owner_code] ?? 0) + (line.amount ?? 0);
    let paid = 0;
    if (credit > 0) {
      if (credit + FEE_TOLERANCE >= total) { paid = total; credit = Math.max(0, credit - total); }
      else { paid = credit; credit = 0; }
    }
    if (paid >= total) continue; // 受け取り済み
    const row = rows.get(cycleForArrival(arrival).key);
    if (!row) continue;
    row.open += 1;
    let rest = paid;
    for (const owner of summary.owners) {
      const amount = byOwner[owner.code] ?? 0;
      const take = Math.min(Math.max(amount, 0), rest);
      rest -= take;
      row.amounts[owner.code] = (row.amounts[owner.code] ?? 0) + amount - take;
    }
  }
  return cycles.map(c => rows.get(c.key)!);
}
