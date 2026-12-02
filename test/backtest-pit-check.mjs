// Point-in-time scoring checks (offline: fixtures only, no network, no database).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import fc from 'fast-check';
import * as metricsModule from '../src/metrics.js';
const require = createRequire(import.meta.url);
const { scoreUniverse, scoreSymbol } = require('../lib/backtest/pit-score.js');
const catalog = JSON.parse(fs.readFileSync(new URL('../data/metrics-catalog.json', import.meta.url), 'utf8'));
let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };

const DAY = 86400;
const T0 = Date.UTC(2022, 0, 3) / 1000; // 2022-01-03
const iso = (t) => new Date(t * 1000).toISOString().slice(0, 10);
const addDays = (d, n) => iso(Date.parse(`${d}T00:00:00Z`) / 1000 + n * DAY);
const N = 700; // weekdays
function weekdays(n) { const out = []; for (let t = T0; out.length < n; t += DAY) { const wd = new Date(t * 1000).getUTCDay(); if (wd !== 0 && wd !== 6) out.push(t); } return out; }
const TS = weekdays(N);
const chartOf = (closes, ts = TS) => ({ meta: { symbol: 'X', currency: 'USD' }, timestamp: ts, indicators: { quote: [{ close: closes, volume: closes.map(() => 1e6) }] } });
const closesFor = (k) => TS.map((_, i) => 50 + k * 7 + 10 * Math.sin(i / (20 + k)) + i * 0.05 * (1 + k % 3));
const rec = (period, kind, periodEnd, k, scale = 1) => ({
  symbol: 'X', period, kind, periodEnd,
  raw: { GrossProfit: (30 + k) * scale, TotalRevenue: 100 * scale, NetIncome: (10 + k) * scale, OperatingIncome: (15 + k) * scale, TotalAssets: 200 * scale, StockholdersEquity: 90 * scale, OperatingCashFlow: (12 + k) * scale }
});
const recordsFor = (k) => [
  rec('FY2021', 'annual', '2021-12-31', k), rec('FY2022', 'annual', '2022-12-31', k + 1), rec('FY2023', 'annual', '2023-12-31', k + 2),
  rec('2022-Q2', 'quarterly', '2022-06-30', k), rec('2022-Q3', 'quarterly', '2022-09-30', k), rec('2022-Q4', 'quarterly', '2022-12-31', k + 1),
  rec('2023-Q1', 'quarterly', '2023-03-31', k + 1), rec('2023-Q2', 'quarterly', '2023-06-30', k + 2), rec('2023-Q3', 'quarterly', '2023-09-30', k + 2)
];
const baseFor = (k, extra = {}) => ({ symbol: `S${k}`, chart: chartOf(closesFor(k)), ...extra });
const universe = (n) => Object.fromEntries(Array.from({ length: n }, (_, k) => [`S${k}`, { base: baseFor(k), records: recordsFor(k) }]));
const score = (inputs, date, minCoverage) => scoreUniverse({ inputs, date, metricsModule, catalog, minCoverage });

// Feature: backtest, Property 1: A Point_In_Time_Score does not change when any price or statement dated after the Decision_Date (or not yet published) is changed or removed
// **Validates: Requirements 4.2, 4.3, 4.8**
{
  const prop = fc.property(
    fc.integer({ min: 330, max: 600 }),                                  // Decision_Date index in the weekday calendar
    fc.integer({ min: 0, max: 2 }),                                      // post-date price action: 0 change, 1 truncate, 2 append
    fc.array(fc.double({ min: 1, max: 500, noNaN: true }), { minLength: 1, maxLength: 5 }),
    fc.double({ min: 0.1, max: 10, noNaN: true }),                       // statement scale for unpublished records
    fc.boolean(),                                                        // add a record dated after the Decision_Date
    (di, action, noise, scale, addFuture) => {
      const date = iso(TS[di]);
      const asOf = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 1000 + DAY - 1;
      const inputs = universe(3);
      const before = score(inputs, date);
      const mutated = {};
      for (const [sym, v] of Object.entries(inputs)) {
        const k = Number(sym.slice(1));
        const closes = v.base.chart.indicators.quote[0].close.map((c, i) => (TS[i] > asOf ? noise[i % noise.length] : c));
        let chart = chartOf(closes);
        if (action === 1) { const keep = TS.filter((t) => t <= asOf); chart = chartOf(closes.slice(0, keep.length), keep); }
        if (action === 2) chart = chartOf([...closes, 777, 888], [...TS, TS[TS.length - 1] + DAY, TS[TS.length - 1] + 2 * DAY]);
        const records = v.records.map((r) => {
          const lag = r.kind === 'annual' ? 75 : 50;
          return r.periodEnd > addDays(date, -lag) ? { ...r, raw: Object.fromEntries(Object.entries(r.raw).map(([n, x]) => [n, x * scale])) } : r;
        });
        if (addFuture) records.push(rec('FY2099', 'annual', addDays(date, 30), k + 5, scale));
        mutated[sym] = { base: { ...v.base, chart }, records };
      }
      return JSON.stringify(before) === JSON.stringify(score(mutated, date));
    });
  try { fc.assert(prop, { numRuns: 150 }); } catch (e) { ok(false, `point-in-time invariance failed: ${e.message}`); }
  console.log('Property 1 (point-in-time invariance) done');
}

// The test is not vacuous: changing a PUBLISHED statement does change a score.
{
  const date = '2023-12-15';
  const a = score(universe(1), date).S0;
  const changed = universe(1);
  changed.S0.records = changed.S0.records.map((r) => (r.period === 'FY2022' ? { ...r, raw: { ...r.raw, GrossProfit: 5 } } : r));
  const b = score(changed, date).S0;
  ok(a.values.grossMargin != null && a.values.grossMargin !== b.values.grossMargin, 'a published statement does change the gross margin');
}

// Publish_Lag: a statement counts only once periodEnd + lag <= date (annual 75 days, quarterly 50 days).
{
  const one = (date) => score({ S0: { base: baseFor(0), records: [rec('FY2022', 'annual', '2022-12-31', 0)] } }, date).S0;
  ok(one('2023-03-10').values.grossMargin === undefined, 'annual statement hidden 69 days after the period end');
  ok(one('2023-03-20').values.grossMargin !== undefined, 'annual statement visible 79 days after the period end');
}

// Score_Coverage follows the 60% rule (default minimum 0.6).
{
  const date = '2023-12-15';
  const priceOnly = score({ S0: { base: baseFor(0), records: [] } }, date).S0;
  const c = priceOnly.coverage;
  ok(c.total > 0 && c.available > 0 && c.available < c.total, 'price-only score has partial coverage');
  ok(Math.abs(c.ratio - c.available / c.total) < 1e-12, 'coverage ratio = available / total');
  ok(c.ratio < 0.6 && priceOnly.usable === false, 'below 60% coverage is not usable by default');
  ok(score({ S0: { base: baseFor(0), records: [] } }, date, c.ratio).S0.usable === true, 'coverage equal to the minimum is usable');
  ok(score({ S0: { base: baseFor(0), records: [] } }, date, Math.min(1, c.ratio + 0.01)).S0.usable === false, 'coverage just under the minimum is not usable');
  const full = score(universe(1), date).S0;
  ok(full.coverage.available > c.available, 'statements raise the coverage');
}

// relativePeVsSector is never scored, even when sector peers are passed in; it is info, not a missing metric.
{
  const LIVE_ONLY = 'relativePeVsSector';
  const sectorPE = { peers: [{ symbol: 'A', price: 10, ttmEps: 1 }, { symbol: 'B', price: 20, ttmEps: 1 }, { symbol: 'C', price: 30, ttmEps: 1 }] };
  const inputs = universe(7);
  inputs.S0.base = baseFor(0, { sectorPE, summary: { summaryDetail: { trailingPE: { raw: 12 } } } });
  const s = score(inputs, '2023-12-15');
  for (const sym of Object.keys(s)) {
    ok(!(LIVE_ONLY in s[sym].scores) && !(LIVE_ONLY in s[sym].values), `${sym}: relativePeVsSector has no value or score`);
    ok(s[sym].methods[LIVE_ONLY] === 'info', `${sym}: relativePeVsSector is info`);
  }
  const lone = scoreSymbol({ symbol: 'S0', base: baseFor(0), records: recordsFor(0), date: '2023-12-15', metricsModule, catalog });
  ok(lone.coverage.total === s.S0.coverage.total, 'relativePeVsSector is not counted in the coverage total');
}

// Peer bands: 5 or more other symbols with a value -> peer method; fewer -> fixed rule.
{
  const date = '2023-12-15';
  const withPeers = score(universe(7), date).S0; // 6 other symbols
  const fewPeers = score(universe(4), date).S0;  // 3 other symbols
  ok(withPeers.methods.grossMargin === 'peer', '6 peers -> peer bands');
  ok(fewPeers.methods.grossMargin === 'fixed', '3 peers -> fixed rule');
  // the peer values come from the other symbols on the same date: adding a peer changes only through that
  const out = score(universe(7), date);
  ok(Object.keys(out).length === 7 && out.S3.date === date, 'every symbol is scored on the date');
}

// Shape: plain JSON, scores 1..5, sleeves from the category scores.
{
  const s = score(universe(2), '2023-12-15').S1;
  ok(JSON.stringify(s) === JSON.stringify(JSON.parse(JSON.stringify(s))), 'score is plain JSON');
  ok(Object.values(s.scores).every((v) => v >= 1 && v <= 5), 'metric scores are 1..5');
  ok(s.sleeves.value === s.categories['relative-value'] && s.sleeves.momentum === s.categories['price-momentum'], 'value and momentum sleeves equal their category');
  const q = [s.categories.profitability, s.categories['cash-flow']].filter((x) => x != null);
  ok(s.sleeves.quality === (q.length ? Math.round((q.reduce((a, b) => a + b, 0) / q.length) * 10) / 10 : null), 'quality sleeve combines Profitability and Cash Flow');
}

// Events: each score carries { move1d, move5d, excess5d, volumeSpike } from eventCheck on the data up to the date.
{
  const KEYS = ['move1d', 'move5d', 'excess5d', 'volumeSpike'];
  const idxCloses = TS.map((_, i) => 4000 + i * 2 + 30 * Math.cos(i / 15));
  const withIdx = (k, closes = closesFor(k)) => ({ symbol: `S${k}`, chart: chartOf(closes), index: { chart: chartOf(idxCloses) } });
  const date = '2023-12-15';
  const asOf = Date.UTC(2023, 11, 15) / 1000 + DAY - 1;
  const full = (k, closes) => ({ chart: chartOf(closes ?? closesFor(k)), index: { chart: chartOf(idxCloses) } });
  const mk = (closes) => ({ S0: { base: withIdx(0, closes), records: recordsFor(0) } });
  const s = score(mk(), date).S0;
  const expected = metricsModule.eventCheck(full(0), { asOf });
  ok(KEYS.every((k) => s.events && k in s.events), 'every score has the four event fields');
  ok(KEYS.every((k) => s.events[k] === (Number.isFinite(expected[k]) ? expected[k] : null)), 'events equal eventCheck on the truncated input');
  ok(Number.isFinite(s.events.move1d) && Number.isFinite(s.events.move5d) && Number.isFinite(s.events.excess5d) && Number.isFinite(s.events.volumeSpike), 'the fixture yields finite event values');
  ok(JSON.stringify(s) === JSON.stringify(JSON.parse(JSON.stringify(s))), 'score with events is plain JSON');
  // a later price spike cannot change an earlier date's events
  const spiked = closesFor(0).map((c, i) => (TS[i] > asOf ? c * 5 : c));
  ok(JSON.stringify(score(mk(spiked), date).S0.events) === JSON.stringify(s.events), 'a later price spike does not change earlier event values');
  // too little history: null, not NaN
  const early = score(mk(), iso(TS[10])).S0;
  ok(KEYS.every((k) => early.events[k] === null || Number.isFinite(early.events[k])) && early.events.move1d === null, 'no event history gives null, not NaN');
}

if (fail) { console.log(`${fail} check(s) failed`); process.exit(1); }
console.log('backtest-pit-check: all checks passed');
