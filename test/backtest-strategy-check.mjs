// Strategy simulation, costs, benchmarks, sizing, splits and ratios (offline: fixtures only, no network, no database).
import { createRequire } from 'node:module';
import fc from 'fast-check';
import { dataFor, baseConfig, catalog } from './backtest-fixtures.mjs';
const require = createRequire(import.meta.url);
const { withDefaults, validate } = require('../lib/backtest/config.js');
const { targetWeights, planTrades } = require('../lib/backtest/sizing.js');
const { select } = require('../lib/backtest/strategy.js');
const { simulate } = require('../lib/backtest/portfolio.js');
const { buyAndHold, indexBenchmark } = require('../lib/backtest/benchmarks.js');
const { summarise, tradeStats, maxDrawdown } = require('../lib/backtest/stats.js');
const { splitDecisionDates, segmentRanges, walkForwardWindows } = require('../lib/backtest/splits.js');
const { moneyWeightedReturn } = require('../lib/backtest/contributions.js');
const { runBacktest } = require('../lib/backtest/index.js');
let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };
const near = (a, b, tol = 1e-9) => typeof a === 'number' && Math.abs(a - b) <= tol;
const assertProp = (name, prop, runs = 100) => { try { fc.assert(prop, { numRuns: runs }); } catch (e) { ok(false, `${name}: ${String(e.message).split('\n')[0]}`); } };

// ---- synthetic fixture: 6 stocks + a bond ETF + an index, 400 weekdays, pre-built scores
const cal = [];
for (let t = Date.UTC(2022, 0, 3); cal.length < 400; t += 86400000) { const d = new Date(t).getUTCDay(); if (d !== 0 && d !== 6) cal.push(new Date(t).toISOString().slice(0, 10)); }
const wave = (base, g, amp, ph, n = cal.length) => ({ dates: cal.slice(0, n), closes: cal.slice(0, n).map((_, i) => base * Math.pow(1 + g, i) * (1 + amp * Math.sin(i / 20 + ph))), adjusted: true, dividendsMissing: false });
const syms = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF'];
const series = Object.fromEntries(syms.map((s, i) => [s, wave(50 + i * 10, 0.0004 + i * 0.0001, 0.05, i)]));
series.BND = wave(100, 0.0001, 0.005, 1);
const flat = (base) => ({ dates: cal, closes: cal.map(() => base), adjusted: true, dividendsMissing: false });
const index = wave(1000, 0.0003, 0.03, 2);
const decisionDates = cal.filter((_, i) => i % 21 === 0 && i > 0);
const sc = (health) => ({ usable: true, health, categories: {}, sleeves: {}, scores: {}, values: {} });
const scoreOn = (k) => Object.fromEntries(syms.map((s, i) => [s, sc(2 + ((i * 7 + k * 3) % 30) / 10)]));
const scores = Object.fromEntries(decisionDates.map((d, k) => [d, scoreOn(k)]));
const mk = (over = {}) => withDefaults({ market: 'US', universe: syms, ...over, strategy: { maxWeight: 0.3, ...(over.strategy || {}) } });
const args = (cfg, extra = {}) => ({ config: cfg, series, scores, decisionDates, ...extra });
const final = (cfg) => simulate(args(cfg)).finalEquity;

// Feature: backtest, Property: cost monotonic - a higher cost never raises the final equity
// **Validates: Requirements 7.5**
assertProp('cost monotonic', fc.property(
  fc.integer({ min: 0, max: 100 }), fc.integer({ min: 0, max: 100 }), fc.integer({ min: 0, max: 100 }), fc.integer({ min: 0, max: 100 }),
  (c1, s1, dc, ds) => {
    const lo = final(mk({ costs: { commissionBps: c1, slippageBps: s1 } }));
    const hi = final(mk({ costs: { commissionBps: c1 + dc, slippageBps: s1 + ds } }));
    return hi <= lo + 1e-9;
  }));

// Feature: backtest, Property: Hit_Rate in [0,1] and Max_Drawdown in [-1,0]
// **Validates: Requirements 10.6**
assertProp('hit rate and drawdown ranges', fc.property(
  fc.array(fc.double({ min: 0.01, max: 1000, noNaN: true }), { minLength: 2, maxLength: 60 }),
  fc.array(fc.double({ min: -0.99, max: 3, noNaN: true }), { maxLength: 30 }),
  (equity, rets) => {
    const rows = equity.map((e, i) => ({ date: new Date(Date.UTC(2023, 0, 2 + i)).toISOString().slice(0, 10), equity: e, flow: 0 }));
    const s = summarise({ run: { equityCurve: rows, trades: [], contributions: [] } });
    const t = tradeStats(rets.map((r, i) => ({ netReturn: r, entryDate: '2023-01-02', exitDate: '2023-02-02', open: i % 5 === 4 })));
    return s.maxDrawdown >= -1 && s.maxDrawdown <= 0 && (t.hitRate === null || (t.hitRate >= 0 && t.hitRate <= 1));
  }));

// Feature: backtest, Property: selection and sizing caps hold
// **Validates: Requirements 6.6**
assertProp('selection and sizing caps', fc.property(
  fc.constantFrom('equal', 'score', 'inverse-vol', 'fixed'),
  fc.array(fc.tuple(fc.double({ min: 2, max: 5, noNaN: true }), fc.double({ min: 0.001, max: 0.1, noNaN: true }), fc.boolean()), { maxLength: 25 }),
  fc.integer({ min: 1, max: 12 }), fc.double({ min: 0.02, max: 1, noNaN: true }), fc.double({ min: 0, max: 0.5, noNaN: true }),
  (method, rows, maxPositions, maxWeight, cashTarget) => {
    const scoresIn = Object.fromEntries(rows.map((r, i) => [`S${i}`, sc(r[0])]));
    const held = rows.map((r, i) => (r[2] ? `S${i}` : null)).filter(Boolean).slice(0, maxPositions);
    const cfg = { ...withDefaults({}).strategy, maxPositions, maxWeight, cash: { target: cashTarget, deploymentCap: 1 }, weighting: { method, fixed: Object.fromEntries(rows.map((r, i) => [`S${i}`, r[1] * 3])), volWindow: 63 } };
    const sel = select({ scores: scoresIn, held, config: cfg });
    const vols = Object.fromEntries(rows.map((r, i) => [`S${i}`, r[1]]));
    const w = targetWeights(sel.targets, { method, fixed: cfg.weighting.fixed, maxWeight, cashTarget, staticSleeve: {}, vols });
    const sum = Object.values(w.weights).reduce((a, b) => a + b, 0);
    return sel.targets.length <= Math.max(maxPositions, held.length) && Object.values(w.weights).every((x) => x >= 0 && x <= maxWeight + 1e-9) && near(sum + w.static + w.cash, 1, 1e-9);
  }));

// Feature: backtest, Property: out-of-sample dates all follow in-sample dates
// **Validates: Requirements 9.2**
assertProp('out-of-sample after in-sample', fc.property(
  fc.uniqueArray(fc.integer({ min: 0, max: 4000 }), { minLength: 2, maxLength: 80 }), fc.double({ min: 0.05, max: 0.95, noNaN: true }),
  (days, share) => {
    const dates = days.map((n) => new Date(Date.UTC(2015, 0, 1) + n * 86400000).toISOString().slice(0, 10));
    const s = splitDecisionDates(dates, share);
    return s.inSample.length + s.outOfSample.length === dates.length && s.inSample.length > 0 && s.outOfSample.length > 0 && s.inSample[s.inSample.length - 1] < s.outOfSample[0];
  }));

// Feature: backtest, Property: walk-forward windows use only earlier dates and do not overlap
// **Validates: Requirements 9.6, 9.7, 9.8**
assertProp('walk-forward windows', fc.property(
  fc.uniqueArray(fc.integer({ min: 0, max: 4000 }), { minLength: 0, maxLength: 60 }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 6 }),
  (days, train, test) => {
    const dates = days.map((n) => new Date(Date.UTC(2015, 0, 1) + n * 86400000).toISOString().slice(0, 10)).sort();
    const w = walkForwardWindows(dates, { train, test });
    if (dates.length < train + test) return w.refused === true && w.missing === train + test - dates.length && /walk-forward needs/.test(w.reason);
    return !w.refused && w.windows.length > 0 && w.windows.every((x, i) => x.train[x.train.length - 1] < x.test[0] && (i === 0 || x.test[0] > w.windows[i - 1].test[w.windows[i - 1].test.length - 1]));
  }));

// ---- a plain run: JSON, ordering, allocation, per-sleeve contribution, trades
{
  const r = simulate(args(mk({ strategy: { staticSleeve: { BND: 0.3 }, cash: { target: 0.1, deploymentCap: 0.5 } }, contribution: { plan: 'dca', amount: 1000, startingCapital: 0, every: { unit: 'months', n: 1 } }, riskFree: 0.02 })));
  ok(!/NaN|Infinity|undefined/.test(JSON.stringify(r)) && r.trades.length > 0, 'a DCA run with a static sleeve and a cash reserve completes as plain JSON');
  ok(r.decisions.every((d) => d.executionDate > d.decisionDate), 'trades follow the Decision_Date');
  ok(r.allocationSeries.every((a) => near(a.stocks + a.staticSleeve + a.cash, 1, 1e-9) && a.cash >= 0), 'the Allocation_Series sums to 1');
  const c = r.sleeveContribution;
  ok(near(c.stocks + c.staticSleeve + c.cash, c.totalReturn, 1e-9), 'per-sleeve contribution sums to the total return');
  ok(r.allocationSeries.some((a) => a.staticSleeve > 0.1), 'the static sleeve is held');
}

// ---- DCA and VA: ratios on the Time_Weighted_Return, XIRR on a known fixture
{
  const flatSeries = { FLAT: flat(100) };
  const cfg = withDefaults({ market: 'US', universe: ['FLAT'], costs: { commissionBps: 0, slippageBps: 0 }, strategy: { maxWeight: 1, maxPositions: 1, entry: { field: 'health', op: '>=', value: 1 }, exit: { field: 'health', op: '<', value: 0.5 } }, contribution: { plan: 'dca', amount: 1000, startingCapital: 0, every: { unit: 'months', n: 1 } } });
  const dd = cal.filter((_, i) => i % 21 === 0 && i > 0);
  const flatScores = Object.fromEntries(dd.map((d) => [d, { FLAT: sc(4) }]));
  const run = simulate({ config: cfg, series: flatSeries, scores: flatScores, decisionDates: dd });
  const s = summarise({ run });
  ok(run.contributions.length >= 10 && run.finalEquity > 5000, 'DCA adds cash every month');
  ok(near(s.timeWeightedReturn, 0, 1e-9) && near(s.maxDrawdown, 0, 1e-12), `a flat price gives a zero Time_Weighted_Return and no drawdown despite deposits (${s.timeWeightedReturn}, ${s.maxDrawdown})`);
  ok(s.moneyWeightedReturn === null || near(s.moneyWeightedReturn, 0, 1e-6), 'XIRR of a flat DCA run is zero');
  const va = simulate({ config: withDefaults({ ...cfg, contribution: { plan: 'va', amount: 1000, startingCapital: 0, every: { unit: 'months', n: 1 }, allowSell: false } }), series: flatSeries, scores: flatScores, decisionDates: dd });
  ok(va.contributions.length > 3 && va.contributions.every((c) => c.amount >= 0) && near(summarise({ run: va }).timeWeightedReturn, 0, 1e-9), 'value averaging only tops up and keeps ratios on the Time_Weighted_Return');
  ok(near(moneyWeightedReturn([{ date: '2021-01-01', amount: 1000 }], 1100, '2022-01-01'), 0.1, 1e-6), 'XIRR on a known fixture: 1000 to 1100 over 365 days is 10%');
  ok(near(moneyWeightedReturn([{ date: '2021-01-01', amount: 1000 }, { date: '2021-07-02', amount: 1000 }], 2000 * 1.0, '2022-01-01'), 0, 1e-6), 'XIRR of money returned unchanged is 0');
}

// ---- both benchmarks use the same Contribution_Plan
{
  const cfg = mk({ contribution: { plan: 'dca', amount: 500, startingCapital: 0, every: { unit: 'months', n: 1 } } });
  const run = simulate(args(cfg));
  const bh = buyAndHold({ config: cfg, series, universe: syms, startDate: run.startDate, endDate: run.endDate, firstExecution: run.decisions[0].executionDate, calendar: run.equityCurve.map((c) => c.date) });
  const ix = indexBenchmark({ config: cfg, indexSeries: index, market: 'US', startDate: run.startDate, endDate: run.endDate, firstExecution: run.decisions[0].executionDate, calendar: run.equityCurve.map((c) => c.date) });
  const sig = (c) => JSON.stringify(c.contributions);
  ok(sig(run) === sig(bh) && sig(run) === sig(ix), 'strategy, Buy_And_Hold and Index benchmarks receive the same contributions');
  ok(bh.equityCurve.length === run.equityCurve.length && ix.equityCurve.length === run.equityCurve.length, 'benchmarks cover the strategy dates');
  const vaCfg = mk({ contribution: { plan: 'va', amount: 500, startingCapital: 0, every: { unit: 'months', n: 1 } } });
  const vr = simulate(args(vaCfg));
  const vb = buyAndHold({ config: vaCfg, series, universe: syms, startDate: vr.startDate, endDate: vr.endDate, firstExecution: vr.decisions[0].executionDate, calendar: vr.equityCurve.map((c) => c.date) });
  ok(JSON.stringify(vr.contributions.map((c) => c.date)) === JSON.stringify(vb.contributions.map((c) => c.date)), 'value averaging benchmark uses the same schedule dates');
}

// ---- Weighting_Method, Cash_Reserve and Deployment_Cap
{
  for (const method of ['equal', 'score', 'inverse-vol', 'fixed']) {
    const cfg = mk({ strategy: { maxWeight: 0.25, weighting: { method, fixed: Object.fromEntries(syms.map((s) => [s, 0.15])), volWindow: 20 } } });
    const r = simulate(args(cfg));
    ok(r.allocationSeries.every((a) => near(a.stocks + a.staticSleeve + a.cash, 1, 1e-9)) && r.trades.length > 0 && !/NaN|Infinity/.test(JSON.stringify(r)), `${method} weighting runs and allocation sums to 1`);
    const t = targetWeights(syms.map((s, i) => ({ symbol: s, score: 3 + i / 4 })), { method, fixed: cfg.strategy.weighting.fixed, maxWeight: 0.25, cashTarget: 0.1, vols: Object.fromEntries(syms.map((s, i) => [s, 0.01 * (i + 1)])) });
    ok(Object.values(t.weights).every((w) => w <= 0.25 + 1e-9) && near(Object.values(t.weights).reduce((a, b) => a + b, 0) + t.cash, 1, 1e-9) && t.cash >= 0.1 - 1e-9, `${method}: weights within caps, cash reserve held`);
  }
  // unfilled slots stay in cash until a later date redeploys them
  const two = cal.filter((_, i) => i === 21 || i === 84);
  const sc2 = { [two[0]]: Object.fromEntries(syms.map((s, i) => [s, sc(i < 2 ? 4 : 2)])), [two[1]]: Object.fromEntries(syms.map((s) => [s, sc(4)])) };
  const cfg = mk({ strategy: { maxWeight: 0.1, noTradeBand: 0 }, costs: { commissionBps: 0, slippageBps: 0 } });
  const r = simulate({ config: cfg, series, scores: sc2, decisionDates: two });
  const at = (d) => r.allocationSeries.find((a) => a.date === d);
  const afterFirst = r.decisions[0].executionDate, afterSecond = r.decisions[1].executionDate;
  ok(near(at(afterFirst).stocks, 0.2, 0.03) && at(afterFirst).cash > 0.75, `two qualifying symbols at 10% leave the rest in cash (${at(afterFirst).stocks.toFixed(3)} / ${at(afterFirst).cash.toFixed(3)})`);
  ok(near(at(afterSecond).stocks, 0.6, 0.06), `a later date redeploys the unfilled slots (${at(afterSecond).stocks.toFixed(3)})`);
  // Cash_Reserve target holds cash back; Deployment_Cap staggers deployment
  const held = simulate({ config: mk({ strategy: { maxWeight: 0.3, cash: { target: 0.25, deploymentCap: 1 } } }), series, scores: sc2, decisionDates: two });
  ok(held.allocationSeries.every((a) => a.cash >= 0.2 - 0.05 || a.date < held.decisions[0].executionDate), 'the Cash_Reserve target is held back');
  const staggered = simulate({ config: mk({ strategy: { maxWeight: 0.3, cash: { target: 0, deploymentCap: 0.25 } }, costs: { commissionBps: 0, slippageBps: 0 } }), series, scores: sc2, decisionDates: two });
  const s1 = staggered.allocationSeries.find((a) => a.date === staggered.decisions[0].executionDate), s2 = staggered.allocationSeries.find((a) => a.date === staggered.decisions[1].executionDate);
  ok(s1.stocks <= 0.25 + 0.02 && s2.stocks > s1.stocks + 0.05, `the Deployment_Cap staggers cash (${s1.stocks.toFixed(3)} then ${s2.stocks.toFixed(3)})`);
}

// ---- rebalance-to-target: drift outside the band is traded, within the band is left
{
  const p = planTrades({ A: 0.09, B: 0.05, C: 0.1, D: 0.2 }, { A: 0.1, B: 0.1, D: 0.1 }, { band: 0.2, mode: 'rebalance-to-target' });
  ok(!('A' in p.deltas) && near(p.deltas.B, 0.05) && near(p.deltas.C, -0.1) && near(p.deltas.D, -0.1), 'drift outside the No_Trade_Band returns to target, within-band holdings are left, exits are sold');
}

// ---- one symbol, mixed currency, warm-up (through the engine)
{
  const one = runBacktest(baseConfig(1), dataFor(1));
  ok(!one.invalid && one.verdict.level !== 'refused' && one.strategy && one.strategy.segments.all.finalEquity > 0, `a single-symbol run completes (${one.verdict?.level})`);
  ok(one.signal.skipped === 'universe too small for a cross-section', 'single-symbol run skips Signal_Diagnostics with a reason');
  ok(runBacktest({ market: 'US', universe: ['AAPL', 'PTT.BK'] }, {}).errors?.some((e) => e.message === 'One market per run'), 'mixed-market universe refused: One market per run');
  const mixed = validate({ market: 'US', universe: ['AAPL'], strategy: { staticSleeve: { 'PTT.BK': 0.1 } } });
  ok(!mixed.valid && mixed.errors.some((e) => /PTT\.BK/.test(e.message)), 'a static sleeve symbol in another currency is refused, naming the symbol');
  const th = validate({ market: 'TH', universe: ['PTT.BK', 'AAPL'] });
  ok(!th.valid, 'mixed-currency run is refused');
  const r = runBacktest(baseConfig(3), dataFor(3));
  const firstEligible = r.coverage.warmup.firstEligibleDate;
  ok(r.coverage.warmup.reason === 'insufficient price warm-up' && firstEligible && r.coverage.perSymbol.every((p) => !p.firstUsable || p.firstUsable >= firstEligible), 'no Decision_Date before the price warm-up');
  const w = runBacktest(baseConfig(3, { strategy: { weighting: { method: 'inverse-vol', volWindow: 400 } } }), dataFor(3));
  ok(w.coverage.warmup.closesNeeded === 401 && w.coverage.warmup.firstEligibleDate > firstEligible, 'the inverse-volatility window lengthens the warm-up');
}

// ---- walk-forward through the engine
{
  const data = dataFor(6);
  const wf = runBacktest(baseConfig(6, { walkForward: true }), data).strategy.walkForward;
  ok(wf && wf.refused === false && wf.windows.length > 0 && wf.windows.every((x) => x.train[1] < x.test[0]), 'walk-forward windows: training ends before the test window starts');
  ok(wf.windows.every((x) => [3, 3.5, 4].includes(x.chosenEntryThreshold) || x.skipped), 'walk-forward chooses from the grid 3.0, 3.5, 4.0');
  const key = catalog.categories[0].metrics[0].key;
  const noTune = runBacktest(baseConfig(6, { walkForward: true, strategy: { entry: { field: `value:${key}`, op: '>=', value: 1 }, exit: { field: 'health', op: '<', value: 3 } } }), data);
  ok(/no numeric Primary_Threshold/.test(noTune.strategy.walkForward.refused) && noTune.strategy.segments.all.finalEquity > 0, 'walk-forward refused without a tunable threshold; the rest of the run completes');

}

// ---- ranges and the Time_Weighted_Return
{
  const masked = summarise({ run: { equityCurve: [{ date: '2023-01-02', equity: 100, flow: 100 }, { date: '2023-01-03', equity: 50 + 1000, flow: 1000 }], trades: [], contributions: [] } });
  ok(near(masked.maxDrawdown, -0.5 + 0.05 - 0.05, 1e-9) || masked.maxDrawdown <= -0.4, `a large deposit cannot mask a drawdown (${masked.maxDrawdown})`);
  ok(maxDrawdown([1, 2, 1, 3]) === -0.5, 'Max_Drawdown of a unit curve');
  const r = runBacktest(baseConfig(8), dataFor(8));
  ok(r.strategy.segments.all.maxDrawdown >= -1 && r.strategy.segments.all.maxDrawdown <= 0 && r.strategy.segments.all.hitRate >= 0 && r.strategy.segments.all.hitRate <= 1, 'whole-run Hit_Rate and Max_Drawdown in range');
  const { outOfSample, inSample } = r.strategy.segments;
  ok(inSample.trades !== undefined && outOfSample.trades !== undefined, 'in-sample and out-of-sample figures are reported');
}

if (fail) { console.log(`${fail} check(s) failed`); process.exit(1); }
console.log('backtest-strategy-check: all checks passed');
