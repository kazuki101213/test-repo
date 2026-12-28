// 2026-12-23 振込日ごとの振込額（2026-12-26 毎週金曜に変更）（ダッシュボード「Amazonペイメント」の表）。画面から切り離して試せるようにした計算。
import { cycleForArrival, expectedArrival, type CardCycle } from './cardDue';

/** 石嶋さんから長部さんへの振込（Amazon2の振込を送ってもらった分）。 */
export interface OwnerTransfer { date: string; amount: number }
/** カード会社のメールで分かった請求額（カード会社ごと・引き落とし日ごとの合計）。 */
export interface CardBill { card: string; date: string; amount: number | null }
// api.ts の AmazonPayoutSummary のうち、ここで使う形だけ（テストで api.ts を読まずに済むように）。
interface PayoutLine { owner_code: string | null; amount: number | null }
interface AmazonPayout { group_end: string | null; fund_transfer_date: string | null; fund_transfer_status: string | null; total: number | null; lines: PayoutLine[] }
interface AmazonPayoutSummary { owners: { code: string; name: string }[]; payouts: AmazonPayout[] }
/** received：その回の振込に充てた受け取り（日付ごと）。2026-12-29 ユーザー指示で表に出す。 */
export interface DueRow { cycle: CardCycle; amounts: Record<string, number>; open: number; received: OwnerTransfer[] }

/** 石嶋さんから送ってもらう流れが始まった日（11/28申請の振込が12/2に入り、その日に送ってもらったのが最初）。これより前に入った振込は数えない。 */
export const COUNT_FROM = '2026-12-01';
/** 振込手数料などで、受け取った額がAmazonの振込より少し少なくても、その回は受け取り済みとみなす。 */
export const FEE_TOLERANCE = 1000;

const requestedAt = (payout: AmazonPayout) => payout.group_end ?? payout.fund_transfer_date;

/**
 * 振込ごとに、銀行に入る見込みの日から回を決めて、人ごとに足す。
 * 受け取った額は、受け取った日までに入っていた振込に、古い順に充てる（2026-12-23 Codexの指摘で日付も見るようにした）。
 * まとめて送ってもらっても、分けて送ってもらっても合う。余った分は、次に受け取った日に、それまでに入った振込へ充てる。
 * 1回の振込の残りが FEE_TOLERANCE 以下なら、振込手数料の分として受け取り済みにする。
 * 充てた額は、表の左の人（AA）の分から先に引く。
 * 2026-12-23 ユーザー指示：受け取りを毎回入力しなくてよいように、振込日が過ぎた回（today より前）は振り込んでもらった前提で受け取り済みにする。
 * 受け取りの記録（transfers）があれば先にそれを充て、そのあと期限が過ぎた回の残りを受け取り済みにする（記録が古い回に正しく充たるように）。
 */
export function dueRows(summary: AmazonPayoutSummary, cycles: CardCycle[], transfers: OwnerTransfer[], today?: string): DueRow[] {
  const rows = new Map(cycles.map(cycle => [cycle.key, { cycle, amounts: Object.fromEntries(summary.owners.map(o => [o.code, 0])), open: 0, received: [] } as DueRow]));
  const payouts = summary.payouts.flatMap(payout => {
    const at = requestedAt(payout);
    // カードからの引き落とし（マイナス）と、銀行への振込に失敗した回（次の振込に足し戻される）は入れない。
    if (!at || (payout.total ?? 0) <= 0 || payout.fund_transfer_status === 'Failed') return [];
    const arrival = expectedArrival(at);
    return arrival >= COUNT_FROM ? [{ payout, arrival, at, rest: payout.total ?? 0 }] : [];
  }).sort((a, b) => a.arrival.localeCompare(b.arrival) || a.at.localeCompare(b.at));
  // 受け取りを、どの回の振込に充てたか（行に「受取」として出す）
  const credit = (item: typeof payouts[number], date: string, amount: number) => {
    const row = rows.get(cycleForArrival(item.arrival).key);
    if (!row || amount <= 0) return;
    const same = row.received.find(r => r.date === date);
    if (same) same.amount += amount; else row.received.push({ date, amount });
  };
  let pool = 0;
  for (const transfer of [...transfers].sort((a, b) => a.date.localeCompare(b.date))) {
    const amount = Math.max(0, transfer.amount);
    // 2026-12-29：受け取った額が、その日までに入った1回の振込の残りと同じ（手数料の分まで）なら、その振込の分として充てる
    // （12/28の¥177,485は12/23申請の振込と同じ額。古い振込から充てると別の回に付いてしまう）
    // 受け取った額が残りより多いときは余りを持ち越すため使わない。候補が2つ以上なら、今までどおり古い順に充てる（2026-12-29 Codexの指摘）
    const candidates = pool === 0 ? payouts.filter(item => item.rest > 0 && item.arrival <= transfer.date && amount <= item.rest && item.rest - amount <= FEE_TOLERANCE) : [];
    const match = candidates.length === 1 ? candidates[0] : undefined;
    if (match) { credit(match, transfer.date, amount); match.rest = 0; continue; }
    pool += amount;
    for (const item of payouts) {
      if (item.rest <= 0) continue;
      if (item.arrival > transfer.date || pool <= 0) break;
      const used = Math.min(pool, item.rest);
      credit(item, transfer.date, used);
      if (pool + FEE_TOLERANCE >= item.rest) { pool = Math.max(0, pool - item.rest); item.rest = 0; }
      else { item.rest -= pool; pool = 0; }
    }
  }
  if (today) for (const item of payouts) if (cycleForArrival(item.arrival).deadline < today) item.rest = 0;
  for (const { payout, arrival, rest } of payouts) {
    if (rest <= 0) continue; // 受け取り済み
    const row = rows.get(cycleForArrival(arrival).key);
    if (!row) continue;
    row.open += 1;
    let paid = (payout.total ?? 0) - rest;
    const byOwner: Record<string, number> = {};
    for (const line of payout.lines) if (line.owner_code) byOwner[line.owner_code] = (byOwner[line.owner_code] ?? 0) + (line.amount ?? 0);
    for (const owner of summary.owners) {
      const amount = byOwner[owner.code] ?? 0;
      const take = Math.min(Math.max(amount, 0), paid);
      paid -= take;
      row.amounts[owner.code] = (row.amounts[owner.code] ?? 0) + amount - take;
    }
  }
  return cycles.map(c => rows.get(c.key)!);
}
