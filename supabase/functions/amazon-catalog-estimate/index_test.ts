import { assertEquals } from 'https://cdn.jsdelivr.net/gh/denoland/deno_std@0.224.0/assert/mod.ts';
import { payoutCorrection, targetCostFor } from './index.ts';

Deno.test('rule target: payout minus the profit rate of the selling price (brackets by payout)', () => {
  assertEquals([targetCostFor(12000, 10000, null), targetCostFor(50000, 42775, null), targetCostFor(70000, 60000, null)], [7240, 32775, 48100]);
  assertEquals(targetCostFor(25000, 20000, 15), 16250);
  // No.96 の例：26,980円・振込23,539円・20% → 23,539 − 5,396
  assertEquals(targetCostFor(26980, 23539, null), 18143);
});

Deno.test('same payout needs no change', () => {
  assertEquals(payoutCorrection({ list_price: 50000, payout_estimate: 40027, target_cost: 30027, target_profit_rate: null }, 40027), null);
});

Deno.test('a rule target is recalculated from the new payout', () => {
  assertEquals(payoutCorrection({ list_price: 50000, payout_estimate: 42775, target_cost: 32775, target_profit_rate: null }, 40027),
    { payout_estimate: 40027, target_cost: 30027, manual_target_kept: false });
});

Deno.test('a one-yen rounding difference still counts as the rule', () => {
  assertEquals(payoutCorrection({ list_price: 50000, payout_estimate: 39111, target_cost: 29112, target_profit_rate: null }, 41859)?.target_cost, 31859);
});

Deno.test('an entered profit rate is used', () => {
  assertEquals(payoutCorrection({ list_price: 25000, payout_estimate: 20000, target_cost: 16250, target_profit_rate: 15 }, 21000)?.target_cost, 17250);
});

Deno.test('a hand-entered target is kept', () => {
  assertEquals(payoutCorrection({ list_price: 40000, payout_estimate: 30000, target_cost: 20000, target_profit_rate: null }, 31000),
    { payout_estimate: 31000, target_cost: 20000, manual_target_kept: true });
});
