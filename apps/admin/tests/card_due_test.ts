import {
  addBusinessDays, cycleForArrival, expectedArrival, isBusinessDay, japaneseHolidays, previousBusinessDay,
  previousCycle, shiftReason, TRANSFER_DAY_CHANGES, upcomingCycles,
} from '../src/cardDue.ts';

function equal(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(JSON.stringify({ actual, expected }));
}

Deno.test('Japanese holidays include equinoxes, substitute and citizens holidays', () => {
  const h2026 = japaneseHolidays(2026);
  for (const day of ['2026-01-01', '2026-01-12', '2026-03-20', '2026-05-06', '2026-09-21', '2026-09-22', '2026-09-23', '2026-11-23'])
    if (!h2026.has(day)) throw new Error(day);
  const h2027 = japaneseHolidays(2027);
  for (const day of ['2027-01-11', '2027-03-21', '2027-03-22', '2027-09-20', '2027-09-23'])
    if (!h2027.has(day)) throw new Error(day);
  equal(h2026.has('2026-09-24'), false);
});

Deno.test('bank business days skip weekends, holidays and new year', () => {
  equal(isBusinessDay('2026-12-25'), true);
  equal(isBusinessDay('2026-12-31'), false);
  equal(isBusinessDay('2027-01-04'), true);
  equal(previousBusinessDay('2027-01-04'), '2026-12-30');
  // Saison mails: 2026-11-04 withdrawal, preparation date 2026-11-02 (11/3 holiday)
  equal(previousBusinessDay('2026-11-04'), '2026-11-02');
});

Deno.test('Amazon payouts arrive two business days after the request (December 2026 records)', () => {
  equal(expectedArrival('2026-12-03T11:23:47Z'), '2026-12-07');
  equal(expectedArrival('2026-12-05T15:31:19Z'), '2026-12-08'); // JST 12/6 (Sun)
  equal(expectedArrival('2026-12-07T05:18:09Z'), '2026-12-09');
  equal(expectedArrival('2026-12-10T12:34:09Z'), '2026-12-14');
  equal(expectedArrival('2026-12-16T09:00:45Z'), '2026-12-18');
  equal(expectedArrival('2026-12-20T07:31:41Z'), '2026-12-22');
  equal(addBusinessDays('2026-12-29', 2), '2027-01-04');
});

Deno.test('weekly cycles: transfer every Friday, each card withdrawal on the last transfer before it (2026-12-26)', () => {
  const [a, b, c, d, e] = upcomingCycles('2026-12-23', 5);
  equal([a.deadline, a.withdrawals.map(w => [w.card, w.actual])], ['2026-12-25', [['アメックス', '2026-12-28'], ['PayPayカード', '2026-12-28']]]);
  // 1/1（金）の週は、2026-12-29 ユーザー指示で12/30ではなく1/4に振り込む。1/4のセゾンは同じ行に出す
  equal([b.deadline, b.withdrawals.map(w => [w.card, w.actual])], ['2027-01-04', [['セゾン', '2027-01-04']]]);
  equal([c.deadline, c.withdrawals.length, d.deadline, d.withdrawals.length], ['2027-01-08', 0, '2027-01-15', 0]);
  equal([e.deadline, e.withdrawals.map(w => w.actual)], ['2027-01-22', ['2027-01-26', '2027-01-27']]);
  equal(upcomingCycles('2027-01-23', 1)[0]!.withdrawals.map(w => w.actual), ['2027-02-04']);
  // 引き落としが金曜なら、その前の週の金曜の行に出す（2027-06-04 は金曜）
  equal(upcomingCycles('2027-05-28', 1)[0]!.withdrawals.map(w => w.actual), ['2027-06-04']);
  equal(upcomingCycles('2026-12-26', 1)[0]!.deadline, '2027-01-04');
  equal(shiftReason('2026-12-26', '2026-12-28'), '26日が土曜');
  equal(previousCycle('2026-12-25').deadline, '2026-12-18');
  equal(previousCycle('2026-12-26').deadline, '2026-12-25');
});

Deno.test('a payout belongs to the first transfer day on or after its arrival', () => {
  equal(cycleForArrival('2026-12-24').deadline, '2026-12-25');
  equal(cycleForArrival('2026-12-25').deadline, '2026-12-25');
  equal(cycleForArrival('2026-12-28').deadline, '2027-01-04');
  equal(cycleForArrival('2026-12-04').deadline, '2026-12-04');
  equal(cycleForArrival('2026-12-07').deadline, '2026-12-11');
});

Deno.test('only the 12/30 transfer day moves to 1/4; every other week and the holiday rule stay (2026-12-29)', () => {
  equal(TRANSFER_DAY_CHANGES, { '2027-01-01': '2027-01-04' });
  // 画面を開く日が12/26〜1/4のどの日でも、次の振込日は1/4、前の回は12/25、その次は1/8
  for (const today of ['2026-12-26', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-03', '2027-01-04'])
    equal(upcomingCycles(today, 3).map(c => c.deadline), ['2027-01-04', '2027-01-08', '2027-01-15']);
  equal(previousCycle('2027-01-04').deadline, '2026-12-25');
  equal(previousCycle('2027-01-08').deadline, '2027-01-04');
  equal(upcomingCycles('2027-01-05', 1)[0]!.deadline, '2027-01-08');
  // 1/4のセゾンは1回だけ、1/4の行に出る
  equal(upcomingCycles('2026-12-01', 8).filter(c => c.withdrawals.some(w => w.actual === '2027-01-04')).map(c => c.deadline), ['2027-01-04']);
  // 12/28〜1/4に入る分は1/4の行、1/5からは1/8の行（どこにも入らない日はない）
  for (const day of ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-03', '2027-01-04']) equal(cycleForArrival(day).key, '2027-01-01');
  equal(cycleForArrival('2026-12-25').deadline, '2026-12-25');
  equal(cycleForArrival('2027-01-05').deadline, '2027-01-08');
  // 決まりは変えない：ほかの年の1/1が金曜の週は、前の営業日のまま（2032-01-02 は金曜で年末年始の休み）
  equal(upcomingCycles('2031-12-27', 1)[0]!.deadline, '2031-12-30');
});
