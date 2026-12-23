import { assertEquals } from 'jsr:@std/assert@1';
import { upcomingCycles, previousCycle } from '../src/cardDue.ts';
import { dueRows } from '../src/payoutDue.ts';
// 2026-12-23 に本番から読んだ Amazon2 の振込（申請日時と合計）。内訳は回ごとに1行にまとめた。
const p = (group_end: string, total: number, status = 'Succeeded') =>
  ({ group_end, fund_transfer_date: group_end, fund_transfer_status: status, total, lines: [{ owner_code: 'AA', amount: total }] });
const fixture: Parameters<typeof dueRows>[0] = {
  owners: [{ code: 'AA', name: '長部一輝' }, { code: 'OO', name: '石嶋俊紀' }],
  payouts: [
    p('2026-12-22T07:07:39+00:00', 232815, 'Processing'), p('2026-12-20T07:31:41+00:00', 416686), p('2026-12-16T09:00:45+00:00', 156851),
    p('2026-12-10T12:34:09+00:00', 50202), p('2026-12-07T05:18:09+00:00', 150011), p('2026-12-05T15:31:19+00:00', 119636),
    p('2026-12-03T11:23:47+00:00', 83978), p('2026-12-01T04:32:31+00:00', 106875), p('2026-11-28T13:04:45+00:00', 143969),
    p('2026-11-24T05:48:18+00:00', 61013, 'Failed'), p('2026-11-13T01:24:14+00:00', -832, 'Unknown'),
  ],
};

const current = upcomingCycles('2026-12-23', 3);
const cycles = [previousCycle(current[0]!.deadline), ...current];

Deno.test('12/2に受け取った¥143,804（11/28の振込 − 手数料）を引く。12/1申請の分は残る', () => {
  const rows = dueRows(fixture, cycles, [{ date: '2026-12-02', amount: 143804 }]);
  assertEquals(rows.map(r => r.amounts.AA), [106875, 1210179, 0, 0]);
  assertEquals(rows.map(r => r.amounts.OO), [0, 0, 0, 0]);
  assertEquals(rows[2]!.open, 0);
});

Deno.test('まとめて送ってもらった額は、古い振込から順に引く', () => {
  const all = dueRows(fixture, cycles, [{ date: '2026-12-02', amount: 143804 }, { date: '2026-12-25', amount: 1317054 }]);
  assertEquals(all.map(r => r.amounts.AA), [0, 0, 0, 0]);
  // 一部だけ：受け取り合計 293,804円 − 11/28の振込 143,969円 − 12/1の振込 106,875円 = 42,960円 を12/3の振込から引く
  const part = dueRows(fixture, cycles, [{ date: '2026-12-02', amount: 143804 }, { date: '2026-12-10', amount: 150000 }]);
  assertEquals(part.map(r => r.amounts.AA), [0, 1210179 - 42960, 0, 0]);
});

Deno.test('受け取りが無いときは全部残る。マイナスの回・振込に失敗した回・11/30より前に入った回は入れない', () => {
  const rows = dueRows(fixture, cycles, []);
  assertEquals(rows[0]!.amounts.AA, 143969 + 106875);
  assertEquals(rows[0]!.open, 2);
});
