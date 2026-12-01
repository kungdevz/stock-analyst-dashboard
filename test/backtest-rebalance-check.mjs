// Rebalance_Trigger checks (offline, no network, no database).
import { createRequire } from 'node:module';
import fc from 'fast-check';
const require = createRequire(import.meta.url);
const { addMonths, stepDates, decisionDates, createSignalGuard } = require('../lib/backtest/rebalance.js');
let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Weekday calendar for 2024
const cal = [];
for (let t = Date.UTC(2024, 0, 1); t < Date.UTC(2025, 0, 1); t += 86400000) {
  const day = new Date(t).getUTCDay();
  if (day !== 0 && day !== 6) cal.push(new Date(t).toISOString().slice(0, 10));
}

ok(addMonths('2024-01-31', 1) === '2024-02-29' && addMonths('2024-11-15', 3) === '2025-02-15' && addMonths('2024-03-10', 12) === '2025-03-10', 'addMonths clamps and rolls the year');

// Periodic by trading days
const d21 = stepDates(cal, { unit: 'days', every: 21 });
ok(d21[0] === cal[0] && d21[1] === cal[21] && d21[2] === cal[42], 'every 21 trading days steps by index');
ok(d21.length === Math.ceil(cal.length / 21), 'every 21 trading days covers the calendar');
ok(stepDates(cal, { unit: 'days', every: 5 }, 10)[0] === cal[10], 'stepping starts at the first usable index');

// Periodic by months
const m3 = stepDates(cal, { unit: 'months', every: 3 });
ok(eq(m3, ['2024-01-01', '2024-04-01', '2024-07-01', '2024-10-01']), `every 3 months from the first date: ${m3}`);
const mSat = stepDates(cal, { unit: 'months', every: 1 }, cal.indexOf('2024-03-15'));
ok(mSat[0] === '2024-03-15' && mSat[1] === '2024-04-15' && mSat[2] === '2024-05-15', 'monthly step lands on a trading day');
ok(stepDates(cal, { unit: 'months', every: 3 }, cal.indexOf('2024-06-14')).includes('2024-12-16'), 'a target on a weekend moves to the next trading day (2024-12-14 is a Saturday)');

// Default trigger and signal-driven candidates
ok(eq(decisionDates(cal, { type: 'periodic', unit: 'months', every: 3 }), m3), 'decisionDates uses periodic stepping');
ok(decisionDates(cal, { type: 'signal' }, { firstUsableIndex: 100 }).length === cal.length - 100, 'signal trigger makes every trading day from the first usable date a candidate');
ok(decisionDates([], { type: 'periodic', unit: 'days', every: 5 }).length === 0, 'empty calendar gives no dates');

// Signal guards
{
  const g = createSignalGuard({ minHoldingDays: 21, cooldownDays: 10 });
  ok(g.canBuy('A', 0) && g.canSell('A', 0) === true, 'unknown symbol is free to trade');
  g.recordBuy('A', 100);
  ok(!g.canSell('A', 120) && g.canSell('A', 121), 'minimum holding blocks a sale before 21 trading days');
  g.recordSell('A', 130);
  ok(!g.canBuy('A', 139) && g.canBuy('A', 140), 'cooldown blocks a re-buy before 10 trading days');
  ok(g.canBuy('B', 131), 'guards are per symbol');
}

// Property: periodic dates are strictly increasing, on the calendar, and start at the start index
// Feature: backtest, Property: periodic Decision_Dates are increasing calendar days from the start
fc.assert(fc.property(
  fc.constantFrom('days', 'months'), fc.integer({ min: 1, max: 40 }), fc.integer({ min: 0, max: cal.length - 1 }),
  (unit, every, start) => {
    const out = stepDates(cal, { unit, every }, start);
    const set = new Set(cal);
    return out[0] === cal[start] && out.every((d, i) => set.has(d) && (i === 0 || d > out[i - 1]));
  }
), { numRuns: 200 });

// Property: signal guard never allows a sale or re-buy inside its gap
// Feature: backtest, Property: signal guard respects minimum holding and cooldown
fc.assert(fc.property(
  fc.integer({ min: 0, max: 50 }), fc.integer({ min: 0, max: 50 }), fc.integer({ min: 0, max: 500 }), fc.integer({ min: 0, max: 100 }),
  (hold, cool, at, dt) => {
    const g = createSignalGuard({ minHoldingDays: hold, cooldownDays: cool });
    g.recordBuy('X', at);
    const sellOk = g.canSell('X', at + dt) === (dt >= hold);
    g.recordSell('X', at + dt);
    return sellOk && g.canBuy('X', at + dt + cool) && (cool === 0 || !g.canBuy('X', at + dt + cool - 1));
  }
), { numRuns: 200 });

console.log(fail ? `backtest-rebalance-check: ${fail} FAILED` : 'backtest-rebalance-check: all passed');
process.exit(fail ? 1 : 0);

