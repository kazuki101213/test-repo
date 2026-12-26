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

// 2026-12-26 毎週金曜の振込に変更：12/4・12/11・12/18・12/25・12/30（1/1が休み）の回
const cycles = upcomingCycles('2026-12-01', 5);
// 入る見込みの日：11/28申請→12/1、12/1→12/3（12/4の回）／12/3→12/7、12/5→12/8、12/7→12/9（12/11の回）／12/10→12/14、12/16→12/18（12/18の回）／12/20→12/22、12/22→12/24（12/25の回）
const W4 = 143969 + 106875, W11 = 83978 + 119636 + 150011, W18 = 50202 + 156851, W25 = 416686 + 232815;

Deno.test('回は毎週金曜（1/1は休みなので12/30）', () => {
  assertEquals(cycles.map(c => c.deadline), ['2026-12-04', '2026-12-11', '2026-12-18', '2026-12-25', '2026-12-30']);
  assertEquals(previousCycle('2026-12-04').deadline, '2026-11-27');
});

Deno.test('12/2に受け取った¥143,804（11/28の振込 − 手数料）を引く。12/1申請の分は残る', () => {
  const rows = dueRows(fixture, cycles, [{ date: '2026-12-02', amount: 143804 }]);
  assertEquals(rows.map(r => r.amounts.AA), [106875, W11, W18, W25, 0]);
  assertEquals(rows.map(r => r.amounts.OO), [0, 0, 0, 0, 0]);
  assertEquals(rows[4]!.open, 0);
});

Deno.test('まとめて送ってもらった額は、古い振込から順に引く', () => {
  const all = dueRows(fixture, cycles, [{ date: '2026-12-02', amount: 143804 }, { date: '2026-12-25', amount: 106875 + W11 + W18 + W25 }]);
  assertEquals(all.map(r => r.amounts.AA), [0, 0, 0, 0, 0]);
  // 一部だけ：12/10の150,000円 − 12/1の振込 106,875円 = 43,125円 を12/3の振込から引く
  const part = dueRows(fixture, cycles, [{ date: '2026-12-02', amount: 143804 }, { date: '2026-12-10', amount: 150000 }]);
  assertEquals(part.map(r => r.amounts.AA), [0, W11 - 43125, W18, W25, 0]);
});

Deno.test('受け取りが無いときは全部残る。マイナスの回・振込に失敗した回・11/30より前に入った回は入れない', () => {
  const rows = dueRows(fixture, cycles, []);
  assertEquals(rows[0]!.amounts.AA, W4);
  assertEquals(rows[0]!.open, 2);
});

Deno.test('受け取った日より後に入る振込には充てない（余りは次に受け取った日に充てる）', () => {
  const early = dueRows(fixture, cycles, [{ date: '2026-12-02', amount: 300000 }]);
  assertEquals(early[0]!.amounts.AA, 106875);
  const later = dueRows(fixture, cycles, [{ date: '2026-12-02', amount: 300000 }, { date: '2026-12-10', amount: 1 }]);
  assertEquals(later[0]!.amounts.AA, 0);
  assertEquals(later[1]!.amounts.AA, W11 - (300001 - 143969 - 106875));
});

Deno.test('手数料の分（1,000円まで）の不足は受け取り済み、それより大きい不足は残る', () => {
  assertEquals(dueRows(fixture, cycles, [{ date: '2026-12-02', amount: 143969 - 1000 }])[0]!.open, 1);
  const short = dueRows(fixture, cycles, [{ date: '2026-12-02', amount: 143969 - 1001 }]);
  assertEquals(short[0]!.open, 2);
  assertEquals(short[0]!.amounts.AA, 1001 + 106875);
});

Deno.test('受け取りを入力しなくても、振込日が過ぎた回は振り込んでもらった前提で受け取り済みにする', () => {
  assertEquals(dueRows(fixture, cycles, [], '2026-12-23').map(r => r.amounts.AA), [0, 0, 0, W25, 0]);
  assertEquals(dueRows(fixture, cycles, [], '2026-12-26').map(r => r.amounts.AA), [0, 0, 0, 0, 0]);
  // 振込日の当日はまだ残す
  assertEquals(dueRows(fixture, cycles, [], '2026-12-25')[3]!.amounts.AA, W25);
  assertEquals(dueRows(fixture, cycles, [{ date: '2026-12-02', amount: 143804 }], '2026-12-23')[3]!.amounts.AA, W25);
});
