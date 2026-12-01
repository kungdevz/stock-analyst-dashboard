// Contribution_Plan checks (offline, no network, no database).
import { createRequire } from 'node:module';
import fc from 'fast-check';
const require = createRequire(import.meta.url);
const { schedule, valueAveragingFlow, timeWeightedCurve, xirr, moneyWeightedReturn } = require('../lib/backtest/contributions.js');
let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

const cal = [];
for (let t = Date.UTC(2024, 0, 1); t < Date.UTC(2025, 0, 1); t += 86400000) {
  const day = new Date(t).getUTCDay();
  if (day !== 0 && day !== 6) cal.push(new Date(t).toISOString().slice(0, 10));
}
const every = { unit: 'months', n: 1 };

// Lump sum: one flow on the first date
{
  const s = schedule({ plan: 'lump', startingCapital: 10000, amount: 500, every }, cal);
  ok(s.length === 1 && s[0].date === cal[0] && s[0].amount === 10000, 'lump sum is one flow of the starting capital on the first date');
}
// DCA: fixed amount each period, 12 monthly flows in 2024
{
  const s = schedule({ plan: 'dca', startingCapital: 0, amount: 500, every }, cal);
  ok(s.length === 12 && s.every((f) => f.amount === 500), 'DCA gives a fixed amount each month');
  ok(s[0].date === '2024-01-01' && s[1].date === '2024-02-01' && s[11].date === '2024-12-02', `DCA dates ${s.map((f) => f.date)}`);
  const q = schedule({ plan: 'dca', startingCapital: 0, amount: 100, every: { unit: 'days', n: 63 } }, cal);
  ok(q[1].date === cal[63], 'DCA by trading days steps by index');
}
// Value averaging: target path grows by the increment; top up only by default
{
  const s = schedule({ plan: 'va', startingCapital: 0, amount: 1000, every }, cal);
  ok(s.length === 12 && s[0].target === 1000 && s[1].target === 2000 && s[11].target === 12000, 'VA target path grows by the increment');
  ok(valueAveragingFlow(2000, 1500) === 500, 'VA tops up to target');
  ok(valueAveragingFlow(2000, 2600) === 0, 'VA never sells down by default');
  ok(valueAveragingFlow(2000, 2600, true) === -600, 'VA sells to target when allowed');
}
ok(schedule({ plan: 'lump', startingCapital: 0, every }, cal).length === 0 && schedule({ plan: 'dca', amount: 5, every }, []).length === 0, 'empty schedules');

// Time_Weighted_Return: a deposit does not count as a return
{
  const { returns, unit } = timeWeightedCurve([{ equity: 1000, flow: 1000 }, { equity: 1100, flow: 0 }, { equity: 2100, flow: 1000 }, { equity: 1890, flow: 0 }]);
  ok(near(returns[0], 0.1) && near(returns[1], 0) && near(returns[2], -0.1), 'flows are removed from the return');
  ok(near(unit[3], 0.99), 'unit value compounds the returns');
}

// XIRR on a known fixture: -1000 on 2023-01-01, +1100 on 2024-01-01 (365 days) -> 10%
{
  const r = xirr([{ date: '2023-01-01', amount: -1000 }, { date: '2024-01-01', amount: 1100 }]);
  ok(near(r, 0.1, 1e-6), `XIRR single period is 10%, got ${r}`);
  const r2 = xirr([{ date: '2023-01-01', amount: -1000 }, { date: '2024-01-01', amount: -1000 }, { date: '2025-01-01', amount: 2310 }]);
  // -1000 - 1000/(1+r) + 2310/(1+r)^2 = 0 -> r = 0.1 with ~365/366-day years
  ok(r2 > 0.099 && r2 < 0.101, `XIRR two deposits near 10%, got ${r2}`);
  ok(xirr([{ date: '2023-01-01', amount: 1 }]) === null && xirr([{ date: '2023-01-01', amount: 100 }, { date: '2024-01-01', amount: 50 }]) === null, 'XIRR is null without a sign change');
  const loss = xirr([{ date: '2023-01-01', amount: -1000 }, { date: '2024-01-01', amount: 900 }]);
  ok(near(loss, -0.1, 1e-6), 'XIRR of a loss is negative');
  ok(near(moneyWeightedReturn([{ date: '2023-01-01', amount: 1000 }], 1100, '2024-01-01'), 0.1, 1e-6), 'moneyWeightedReturn turns contributions into outflows');
}

// Property: XIRR reproduces the rate used to build a final value
// Feature: backtest, Property: XIRR recovers a known annual rate
fc.assert(fc.property(fc.double({ min: -0.5, max: 1, noNaN: true }), fc.integer({ min: 1, max: 5 }), (rate, yrs) => {
  const days = 365 * yrs;
  const end = new Date(Date.UTC(2020, 0, 1) + days * 86400000).toISOString().slice(0, 10);
  const r = xirr([{ date: '2020-01-01', amount: -1000 }, { date: end, amount: 1000 * Math.pow(1 + rate, yrs) }]);
  return r != null && Math.abs(r - rate) < 1e-6;
}), { numRuns: 200 });

// Property: DCA total contributed equals amount times the number of flows
// Feature: backtest, Property: DCA flows are fixed and ordered
fc.assert(fc.property(fc.integer({ min: 1, max: 5000 }), fc.integer({ min: 1, max: 6 }), (amount, n) => {
  const s = schedule({ plan: 'dca', amount, startingCapital: 0, every: { unit: 'months', n } }, cal);
  return s.every((f, i) => f.amount === amount && (i === 0 || f.date > s[i - 1].date)) && s.length === Math.ceil(12 / n);
}), { numRuns: 100 });

console.log(fail ? `backtest-contributions-check: ${fail} FAILED` : 'backtest-contributions-check: all passed');
process.exit(fail ? 1 : 0);

