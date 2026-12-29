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

// 2026-12-26 毎週金曜の振込に変更：12/4・12/11・12/18・12/25・1/4（1/1の週。2026-12-29 ユーザー指示で12/30から1/4に変更）の回
const cycles = upcomingCycles('2026-12-01', 5);
// 入る見込みの日：11/28申請→12/1、12/1→12/3（12/4の回）／12/3→12/7、12/5→12/8、12/7→12/9（12/11の回）／12/10→12/14、12/16→12/18（12/18の回）／12/20→12/22、12/22→12/24（12/25の回）
const W4 = 143969 + 106875, W11 = 83978 + 119636 + 150011, W18 = 50202 + 156851, W25 = 416686 + 232815;

Deno.test('回は毎週金曜（1/1の週だけ1/4）', () => {
  assertEquals(cycles.map(c => c.deadline), ['2026-12-04', '2026-12-11', '2026-12-18', '2026-12-25', '2027-01-04']);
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
  // 一部だけ：12/10の140,000円 − 12/1の振込 106,875円 = 33,125円 を12/3の振込から引く
  const part = dueRows(fixture, cycles, [{ date: '2026-12-02', amount: 143804 }, { date: '2026-12-10', amount: 140000 }]);
  assertEquals(part.map(r => r.amounts.AA), [0, W11 - 33125, W18, W25, 0]);
  assertEquals(part.map(r => r.received), [[{ date: '2026-12-02', amount: 143804 }, { date: '2026-12-10', amount: 106875 }], [{ date: '2026-12-10', amount: 33125 }], [], [], []]);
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

Deno.test('振込日が過ぎても0にしない。行はその金曜日に振り込む額（2026-12-29 ユーザー指示）', () => {
  assertEquals(dueRows(fixture, cycles, []).map(r => r.amounts.AA), [W4, W11, W18, W25, 0]);
  // 12/2の受け取り（11/28申請の分）だけ12/4の行から外れる
  assertEquals(dueRows(fixture, cycles, [{ date: '2026-12-02', amount: 143804 }]).map(r => r.amounts.AA), [106875, W11, W18, W25, 0]);
});

Deno.test('受け取った額が1回の振込と同じ（手数料の分まで）なら、その振込の回に充てて「受取」に出す（2026-12-29）', () => {
  // 12/10の150,000円は12/7申請の150,011円（12/9着、12/11の回）と同じ額なので、古い12/1申請の分ではなく12/11の回に充てる
  const rows = dueRows(fixture, cycles, [{ date: '2026-12-02', amount: 143804 }, { date: '2026-12-10', amount: 150000 }]);
  assertEquals(rows.map(r => r.amounts.AA), [106875, W11 - 150011, W18, W25, 0]);
  assertEquals(rows[1]!.received, [{ date: '2026-12-10', amount: 150000 }]);
  // 本番：12/28に石嶋さんから¥177,485（12/23申請の振込と同じ額）→ 12/25の行から外れ、12/25は12/20・12/22申請の分、1/4（12/30から変更）はそのまま
  const real = { ...fixture, payouts: [...fixture.payouts, p('2026-12-23T09:36:01+00:00', 177485), p('2026-12-26T11:06:07+00:00', 228197), p('2026-12-27T21:49:50+00:00', 138273, 'Processing')] };
  const now = dueRows(real, upcomingCycles('2026-12-25', 2), [{ date: '2026-12-02', amount: 143804 }, { date: '2026-12-28', amount: 177485 }]);
  assertEquals(now.map(r => r.received), [[{ date: '2026-12-28', amount: 177485 }], []]);
  assertEquals(now.map(r => r.amounts.AA), [416686 + 232815, 228197 + 138273]);
  assertEquals(now.map(r => r.cycle.deadline), ['2026-12-25', '2027-01-04']);
  // 12/29に申請された分は1/4に入る見込みなので1/4の行、12/30に申請された分は1/5なので1/8の行。どちらも1回だけ数える
  const next = { ...real, payouts: [...real.payouts, p('2026-12-29T03:00:00+00:00', 1000), p('2026-12-30T03:00:00+00:00', 20)] };
  assertEquals(dueRows(next, upcomingCycles('2026-12-25', 3), [{ date: '2026-12-02', amount: 143804 }, { date: '2026-12-28', amount: 177485 }]).map(r => r.amounts.AA),
    [416686 + 232815, 228197 + 138273 + 1000, 20]);
});

Deno.test('一致として扱わないとき：受け取りが振込より多い、候補が2つ以上', () => {
  // 106,875円の振込（12/3着）に107,000円：多い分は持ち越すので、古い順（11/28申請の143,969円から）に充てる
  const over = dueRows(fixture, cycles, [{ date: '2026-12-03', amount: 107000 }]);
  assertEquals(over[0]!.amounts.AA, 143969 + 106875 - 107000);
  // 同じ額の振込が2回あると、どちらか決めずに古い順に充てる
  const twin = { ...fixture, payouts: [p('2026-12-01T04:32:31+00:00', 50000), p('2026-12-03T11:23:47+00:00', 50000)] };
  const rows = dueRows(twin, cycles, [{ date: '2026-12-08', amount: 50000 }]);
  assertEquals(rows.map(r => r.amounts.AA), [0, 50000, 0, 0, 0]);
  assertEquals(rows[0]!.received, [{ date: '2026-12-08', amount: 50000 }]);
});
