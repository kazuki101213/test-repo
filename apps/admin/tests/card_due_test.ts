import {
  addBusinessDays, cycleForArrival, expectedArrival, isBusinessDay, japaneseHolidays, previousBusinessDay,
  previousCycle, shiftReason, upcomingCycles,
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

Deno.test('card cycles: deadline is the business day before the actual withdrawal', () => {
  const [a, b, c, d] = upcomingCycles('2026-12-23', 4);
  equal([a.deadline, a.withdrawals.map(w => w.actual)], ['2026-12-25', ['2026-12-28', '2026-12-28']]);
  equal([b.deadline, b.withdrawals.map(w => w.actual)], ['2026-12-30', ['2027-01-04']]);
  equal([c.deadline, c.withdrawals.map(w => w.actual)], ['2027-01-25', ['2027-01-26', '2027-01-27']]);
  equal(d.deadline, '2027-02-03');
  equal(shiftReason('2026-12-26', '2026-12-28'), '26日が土曜');
  equal(previousCycle('2026-12-25').deadline, '2026-12-03');
});

Deno.test('a payout belongs to the first cycle whose deadline is on or after its arrival', () => {
  equal(cycleForArrival('2026-12-24').deadline, '2026-12-25');
  equal(cycleForArrival('2026-12-25').deadline, '2026-12-25');
  equal(cycleForArrival('2026-12-28').deadline, '2026-12-30');
  equal(cycleForArrival('2026-12-04').deadline, '2026-12-25');
  equal(cycleForArrival('2026-12-03').deadline, '2026-12-03');
});
