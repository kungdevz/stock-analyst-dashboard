// Smoke checks for sizing, strategy, portfolio, benchmarks, stats and splits (offline, no network).
// The full strategy suite is test/backtest-strategy-check.mjs (task 4.4).
import { createRequire } from 'node:module';
import fc from 'fast-check';
const require = createRequire(import.meta.url);
const { withDefaults } = require('../lib/backtest/config.js');
const { targetWeights, planTrades } = require('../lib/backtest/sizing.js');
const { select } = require('../lib/backtest/strategy.js');
const { simulate, costLadder } = require('../lib/backtest/portfolio.js');
const { buyAndHold, indexBenchmark } = require('../lib/backtest/benchmarks.js');
const { summarise, benchmarkSummary, maxDrawdown, bootstrapCI } = require('../lib/backtest/stats.js');
const { segmentRanges, walkForwardWindows, withThreshold } = require('../lib/backtest/splits.js');
let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };
const near = (a, b, tol = 1e-9) => typeof a === 'number' && Math.abs(a - b) <= tol;

// ---- sizing: weights >= 0, capped, weights + static + cash = 1
// Feature: backtest, Property 3: every Weighting_Method sizes within the caps and the weights plus cash sum to 1
fc.assert(fc.property(
  fc.constantFrom('equal', 'score', 'inverse-vol', 'fixed'),
  fc.array(fc.tuple(fc.double({ min: 0.5, max: 5, noNaN: true }), fc.double({ min: 0.001, max: 0.1, noNaN: true })), { minLength: 0, maxLength: 20 }),
  fc.double({ min: 0.02, max: 1, noNaN: true }), fc.double({ min: 0, max: 0.5, noNaN: true }), fc.double({ min: 0, max: 0.4, noNaN: true }),
  (method, rows, maxWeight, cashTarget, stat) => {
    const holdings = rows.map((r, i) => ({ symbol: `S${i}`, score: r[0] }));
    const vols = Object.fromEntries(rows.map((r, i) => [`S${i}`, r[1]]));
    const fixed = Object.fromEntries(rows.map((r, i) => [`S${i}`, r[1] * 3]));
    const t = targetWeights(holdings, { method, fixed, maxWeight, cashTarget, staticSleeve: stat ? { BND: stat } : {}, vols });
    const sum = Object.values(t.weights).reduce((a, b) => a + b, 0);
    return Object.values(t.weights).every((w) => w >= 0 && w <= maxWeight + 1e-9) && near(sum + t.static + t.cash, 1, 1e-9) && t.cash + 1e-9 >= Math.min(cashTarget, 1 - t.static);
  }
), { numRuns: 200 });
{
  const t = targetWeights([{ symbol: 'A', score: 4 }, { symbol: 'B', score: 4 }], { method: 'equal', maxWeight: 0.1 });
  ok(near(t.weights.A, 0.1) && near(t.cash, 0.8), 'unfilled slots stay in cash');
  const iv = targetWeights([{ symbol: 'A', score: 4 }, { symbol: 'B', score: 4 }], { method: 'inverse-vol', maxWeight: 1, vols: { A: 0.01, B: null } });
  ok(near(iv.weights.A, 0.5) && iv.notes.length === 1, 'inverse-vol falls back to equal and records it');
  const sc = targetWeights([{ symbol: 'A', score: 4 }, { symbol: 'B', score: 2 }], { method: 'score', maxWeight: 1 });
  ok(near(sc.weights.A, 2 / 3), 'score weighting is proportional to the health score');
  // plan: within band untouched, outside band traded, exit sold, deployment cap staggers buys
  const p = planTrades({ A: 0.09, B: 0.05, C: 0.1 }, { A: 0.1, B: 0.1 }, { band: 0.2 });
  ok(!('A' in p.deltas) && near(p.deltas.B, 0.05) && near(p.deltas.C, -0.1), 'band: A within 20% left alone, B topped up, C exit sold');
  const so = planTrades({ A: 0.2 }, { A: 0.1 }, { mode: 'signal-only' });
  ok(Object.keys(so.deltas).length === 0, 'signal-only never trims a holding that stays');
  const cap = planTrades({}, { A: 0.4, B: 0.4 }, { deploymentCap: 0.5 });
  ok(near(cap.deltas.A + cap.deltas.B, 0.5), 'deployment cap limits buying to half the available cash');
}

// ---- strategy select
{
  const cfg = withDefaults({}).strategy;
  const s = (health, extra = {}) => ({ usable: true, health, categories: {}, sleeves: {}, scores: {}, values: {}, ...extra });
  const r = select({ scores: { A: s(4), B: s(4), C: s(3.2), D: s(2.5), E: s(4.5), F: null }, held: ['C', 'D', 'F', 'G'], config: cfg, date: '2023-01-02' });
  ok(JSON.stringify(r.buys) === JSON.stringify(['E', 'A', 'B']), `buys ranked by score then symbol ${r.buys}`);
  ok(JSON.stringify(r.sells) === JSON.stringify(['D']), `exit sells D ${r.sells}`);
  ok(r.keeps.includes('C') && r.keeps.includes('F') && r.keeps.includes('G') && r.notes.filter((n) => n.note === 'no score').length === 2, 'neither rule keeps; no usable score keeps with a note');
  const both = select({ scores: { A: s(4) }, held: ['A'], config: { ...cfg, exit: { field: 'health', op: '>=', value: 3 } } });
  ok(both.sells.length === 1, 'Exit wins when both rules are true for a held symbol');
  const slots = select({ scores: { A: s(4), B: s(4), C: s(4) }, held: [], config: { ...cfg, maxPositions: 2 } });
  ok(slots.buys.length === 2 && slots.notes.some((n) => n.symbol === 'C'), 'slot cap respected');
}

// ---- portfolio fixture: 6 stocks + bond ETF + index, weekdays over 2.5 years
const cal = [];
for (let t = Date.UTC(2022, 0, 3); t < Date.UTC(2024, 6, 1); t += 86400000) { const d = new Date(t).getUTCDay(); if (d !== 0 && d !== 6) cal.push(new Date(t).toISOString().slice(0, 10)); }
const wave = (base, g, amp, ph) => ({ dates: cal, closes: cal.map((_, i) => base * Math.pow(1 + g, i) * (1 + amp * Math.sin(i / 20 + ph))), adjusted: true, dividendsMissing: false });
const syms = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF'];
const series = Object.fromEntries(syms.map((s, i) => [s, wave(50 + i * 10, 0.0004 + i * 0.0001, 0.05, i)]));
series.BND = wave(100, 0.0001, 0.005, 1);
const index = wave(1000, 0.0003, 0.03, 2);
const decisionDates = cal.filter((_, i) => i % 63 === 0 && i > 70);
const scoreOn = (d, k) => Object.fromEntries(syms.map((s, i) => [s, { usable: true, health: 2 + ((i * 7 + k * 3) % 30) / 10, categories: {}, sleeves: {}, scores: {}, values: {} }]));
const scores = Object.fromEntries(decisionDates.map((d, k) => [d, scoreOn(d, k)]));
const mk = (over = {}) => withDefaults({ market: 'US', universe: syms, ...over, strategy: { maxWeight: 0.3, ...(over.strategy || {}) } });
const args = (cfg) => ({ config: cfg, series, scores, decisionDates });
{
  const cfg = mk();
  const r = simulate(args(cfg));
  const text = JSON.stringify(r);
  ok(!/NaN|Infinity|undefined/.test(text), 'portfolio result is plain JSON');
  ok(r.equityCurve.length > 100 && r.trades.length > 0 && r.decisions.length > 0, `simulation ran: ${r.equityCurve.length} days, ${r.trades.length} trades`);
  ok(r.decisions.every((d) => d.executionDate > d.decisionDate), 'trades execute after the Decision_Date');
  ok(r.allocationSeries.every((a) => near(a.stocks + a.staticSleeve + a.cash, 1, 1e-9) && a.cash >= 0), 'allocation sums to 1');
  const sc = r.sleeveContribution;
  ok(near(sc.stocks + sc.staticSleeve + sc.cash, sc.totalReturn, 1e-9), `sleeve contributions sum to the total return ${sc.stocks + sc.staticSleeve + sc.cash} vs ${sc.totalReturn}`);
  ok(r.costs.paid > 0 && r.turnoverPerYear.length > 0, 'costs and turnover reported');
  const ladder = costLadder(args(cfg));
  ok(ladder.finalEquity0x >= ladder.finalEquity1x && ladder.finalEquity1x >= ladder.finalEquity2x, `cost monotonic ${JSON.stringify(ladder)}`);
  ok(r.trades.every((t) => t.open || t.exitDate > t.entryDate), 'closed trades exit after entry');
}
// static sleeve + cash target + DCA + signal-only
{
  const cfg = mk({ strategy: { staticSleeve: { BND: 0.3 }, cash: { target: 0.1, deploymentCap: 0.5 } }, contribution: { plan: 'dca', amount: 1000, startingCapital: 0, every: { unit: 'months', n: 1 } }, riskFree: 0.02 });
  const r = simulate(args(cfg));
  ok(r.contributions.length > 20 && r.allocationSeries.some((a) => a.staticSleeve > 0.1), 'DCA contributions and a static sleeve are held');
  const last = r.allocationSeries[r.allocationSeries.length - 1];
  ok(last.cash >= 0 && near(last.stocks + last.staticSleeve + last.cash, 1, 1e-9), 'final allocation valid');
  ok(r.moneyWeightedReturn === null || Number.isFinite(r.moneyWeightedReturn), 'XIRR is finite or null');
  const sig = simulate({ ...args(mk({ strategy: { rebalance: { type: 'signal' } }, contribution: { plan: 'dca', amount: 1000, startingCapital: 0, every: { unit: 'months', n: 1 } } })), decisionDates: cal.filter((_, i) => i > 70), scores: Object.fromEntries(cal.filter((_, i) => i > 70).map((d, k) => [d, scoreOn(d, Math.floor(k / 40))])) });
  ok(sig.contributions.length > 20 && sig.trades.length > 0 && !/NaN|Infinity/.test(JSON.stringify(sig)), 'signal-driven run receives DCA contributions and trades');
}

// ---- benchmarks, stats, splits
{
  const cfg = mk();
  const run = simulate(args(cfg));
  const calendar = run.equityCurve.map((c) => c.date);
  const bh = buyAndHold({ config: cfg, series, universe: syms, startDate: run.startDate, endDate: run.endDate, firstExecution: run.decisions[0].executionDate, calendar });
  const ix = indexBenchmark({ config: cfg, indexSeries: index, market: 'US', startDate: run.startDate, endDate: run.endDate, firstExecution: run.decisions[0].executionDate, calendar });
  ok(bh.equityCurve.length === calendar.length && ix.equityCurve.length === calendar.length, 'benchmarks cover the same dates');
  const short = indexBenchmark({ config: cfg, indexSeries: { dates: index.dates.slice(200), closes: index.closes.slice(200) }, market: 'US', startDate: run.startDate, endDate: run.endDate, calendar });
  ok(short.omitted && /first date/.test(short.omitted), 'index omitted with a reason when an endpoint price is missing');
  const th = indexBenchmark({ config: mk({ market: 'TH' }), indexSeries: index, market: 'TH', startDate: run.startDate, endDate: run.endDate, calendar });
  ok(/SET50/.test(th.note) && th.symbol === 'TDEX.BK', 'TDEX.BK proxy note');
  const seg = segmentRanges(calendar, decisionDates, 0.3);
  ok(seg.inSample.to < seg.outOfSample.from && seg.outOfSample.decisionDates[0] > seg.inSample.decisionDates[seg.inSample.decisionDates.length - 1], 'out-of-sample follows in-sample');
  const all = summarise({ run, buyHold: bh, index: ix, boundaries: decisionDates, seed: 7 });
  const oos = summarise({ run, buyHold: bh, index: ix, from: seg.outOfSample.from, to: seg.outOfSample.to, boundaries: seg.outOfSample.decisionDates, seed: 7 });
  const again = summarise({ run, buyHold: bh, index: ix, boundaries: decisionDates, seed: 7 });
  ok(JSON.stringify(all) === JSON.stringify(again), 'summary (incl. bootstrap CI) is deterministic');
  ok(all.maxDrawdown >= -1 && all.maxDrawdown <= 0 && (all.hitRate === null || (all.hitRate >= 0 && all.hitRate <= 1)), 'Hit_Rate in [0,1], Max_Drawdown in [-1,0]');
  ok(all.confidenceInterval && all.confidenceInterval.low <= all.confidenceInterval.high, 'CI present');
  ok(all.sharpe !== null && all.beta !== null && all.annualReturn !== null, `ratios present ${all.sharpe} ${all.beta} ${all.annualReturn}`);
  ok(oos.trades !== undefined && !/NaN|Infinity/.test(JSON.stringify(oos)), 'segment summary is plain JSON');
  const b = benchmarkSummary({ bench: bh, index: ix });
  ok(b.maxDrawdown <= 0 && b.finalEquity > 0, 'benchmark summary');
  // a big deposit cannot mask a drawdown: unit curve drops 50% regardless of equity
  const masked = summarise({ run: { equityCurve: [{ date: '2023-01-02', equity: 100, flow: 100 }, { date: '2023-01-03', equity: 50 + 1000, flow: 1000 }], trades: [], contributions: [] } });
  ok(near(masked.maxDrawdown, -0.95 + 0.45, 1e-9) || masked.maxDrawdown < -0.4, `drawdown on the Time_Weighted_Return ${masked.maxDrawdown}`);
  ok(maxDrawdown([1, 2, 1, 3]) === -0.5, 'maxDrawdown');
  ok(bootstrapCI([0.1], {}).interval === null && bootstrapCI([0.1, 0.2, 0.3], { seed: 1 }).interval.low <= 0.3, 'CI needs 2 periods');
  const wf = walkForwardWindows(decisionDates.slice(0, 3), { train: 4, test: 2 });
  ok(wf.refused && wf.missing === 3, 'walk-forward refuses when windows do not fit, naming the missing dates');
  const ok2 = walkForwardWindows(decisionDates, { train: 4, test: 2 });
  ok(!ok2.refused && ok2.windows.every((w) => w.train[w.train.length - 1] < w.test[0]) && ok2.windows.every((w, i) => i === 0 || w.test[0] > ok2.windows[i - 1].test[ok2.windows[i - 1].test.length - 1]), 'walk-forward windows are non-overlapping and ordered');
  const th2 = withThreshold({ field: 'health', op: '>=', value: 3.5 }, { field: 'health', op: '<', value: 3 }, 4);
  ok(th2.entry.value === 4 && th2.exit.value === 3.5, 'threshold grid sets exit = entry - 0.5');
  ok(withThreshold({ field: 'value:pe', op: '>=', value: 3 }, { field: 'health', op: '<', value: 3 }, 4) === null, 'no tunable threshold');
}

if (fail) { console.log(`${fail} check(s) failed`); process.exit(1); }
console.log('backtest-smoke-check: all checks passed');
