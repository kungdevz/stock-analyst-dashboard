// Signal_Diagnostics checks (offline, no network, no database).
import { createRequire } from 'node:module';
import fc from 'fast-check';
const require = createRequire(import.meta.url);
const { analyse, forwardReturn, spearman, quantileGroups, SLEEVE_FIELDS } = require('../lib/backtest/signal.js');
const { SLEEVE_CATEGORIES } = require('../lib/backtest/pit-score.js');
let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };
const near = (a, b, tol = 1e-9) => typeof a === 'number' && Math.abs(a - b) <= tol;
const iso = (t) => new Date(t).toISOString().slice(0, 10);

// Daily series (every calendar day) growing at a fixed daily rate g from 2022-01-01 for 900 days.
const T0 = Date.UTC(2022, 0, 1);
const growth = (g, days = 900) => {
  const dates = [], closes = [];
  for (let d = 0; d < days; d++) { dates.push(iso(T0 + d * 86400000)); closes.push(100 * Math.pow(1 + g, d)); }
  return { dates, closes, adjusted: true, dividendsMissing: false };
};

// ---- Forward_Return equals the known close-to-close return
{
  const s = growth(0.001);
  const f = forwardReturn(s, '2022-02-01', 252);
  ok(f.value !== undefined && near(f.value, Math.pow(1.001, 365) - 1, 1e-9), `forward return ${f.value}`);
  ok(forwardReturn(s, '2024-05-01', 252).excluded !== undefined, 'a window past the series end is excluded with a reason');
  ok(forwardReturn(s, '2021-01-01', 252).excluded !== undefined, 'no close on or before the Decision_Date is excluded');
}

// ---- perfect-ranking fixture: the higher the score, the higher the forward return
const symbols = Array.from({ length: 10 }, (_, i) => `S${String(i).padStart(2, '0')}`);
const series = Object.fromEntries(symbols.map((s, i) => [s, growth(0.0002 * (i + 1))]));
const score = (i, k) => ({ symbol: symbols[i], usable: true, health: 1 + i * 0.4, categories: { a: 1 + i * 0.4, b: 5 - i * 0.4 }, sleeves: { value: 1 + i * 0.4, quality: 5 - i * 0.4, momentum: 1 + i * 0.4 }, k });
const dates = ['2022-02-01', '2022-05-01', '2022-08-01'];
const grid = Object.fromEntries(dates.map((d) => [d, Object.fromEntries(symbols.map((s, i) => [s, score(i)]))]));
const index = growth(0.0003);
const res = analyse({ grid, series, indexSeries: index, groups: 5 });
{
  const health = res.components.find((c) => c.field === 'health');
  const means = health.groups.map((g) => g.meanReturn);
  ok(means.every((m, i) => i === 0 || m > means[i - 1]), `quantile means ordered ${means}`);
  ok(near(health.averageIC, 1) && health.signalHitRate === 1 && health.topMinusBottom > 0, 'perfect ranking: IC 1, hit rate 1, positive spread');
  const inv = res.components.find((c) => c.field === 'category:b');
  ok(near(inv.averageIC, -1) && inv.topMinusBottom < 0, 'a reversed category gives IC -1');
  ok(health.groups.every((g) => near(g.exBenchmark, g.meanReturn - (Math.pow(1.0003, 365) - 1), 1e-9)), 'group minus Index_Benchmark forward return');
  ok(health.groups.every((g) => g.volatility >= 0 && g.drawdown <= 0), 'group volatility >= 0 and drawdown <= 0');
  // group 1 holds S00,S01: both positive returns, so the drawdown is 0 (no negative forward return)
  ok(health.groups[0].drawdown === 0, 'drawdown of an all-positive group is 0');
}

// ---- sleeve composition
{
  const names = res.components.map((c) => c.field);
  ok(SLEEVE_FIELDS.every((f) => names.includes(f)), 'Value, Quality and Momentum sleeves are analysed');
  const q = res.components.find((c) => c.field === 'sleeve:quality');
  ok(q.label === 'Quality_Sleeve' && near(q.averageIC, -1), 'quality sleeve is read from sleeves.quality');
  ok(typeof res.sleeveNote === 'string' && /Group_Volatility/.test(res.sleeveNote), 'the sleeve note is stated');
  ok(JSON.stringify(SLEEVE_CATEGORIES) === JSON.stringify({ value: ['relative-value'], quality: ['profitability', 'cash-flow'], momentum: ['price-momentum'] }), 'sleeve composition: Value = Relative Value, Quality = Profitability + Cash Flow, Momentum = Price Momentum');
}

// ---- losses show in the group drawdown
{
  const down = Object.fromEntries(symbols.map((s, i) => [s, growth(-0.001 + 0.0001 * i)]));
  const r = analyse({ grid, series: down, groups: 5, fields: ['health'] });
  const g1 = r.components[0].groups[0];
  ok(g1.drawdown < 0 && g1.drawdown <= g1.meanReturn + 1e-9, `drawdown is the most negative return ${g1.drawdown}`);
}

// ---- skipping rules
{
  const small = Object.fromEntries(dates.map((d) => [d, Object.fromEntries(symbols.slice(0, 3).map((s, i) => [s, score(i)]))]));
  const r = analyse({ grid: small, series, groups: 5, fields: ['health'] });
  ok(r.components[0].skipped.some((x) => /fewer symbols/.test(x.reason)) && r.components[0].spreadDates === 0, 'grouping skipped when fewer symbols than groups');
  const one = analyse({ grid: { '2022-02-01': { S00: score(0) } }, series, groups: 5, fields: ['health'] });
  ok(one.components[0].averageIC === null && one.components[0].skipped.length === 1, 'no IC with fewer than 2 symbols, reason recorded');
  ok(quantileGroups([{ symbol: 'A', score: 1 }], 5) === null, 'quantileGroups needs at least as many items as groups');
  ok(res.exclusions.length === 0 && analyse({ grid, series: {}, groups: 5 }).exclusions.length === dates.length * symbols.length, 'a symbol with no prices is excluded and recorded');
}

// ---- JSON hygiene
{
  const text = JSON.stringify(res);
  ok(!/NaN|Infinity|undefined/.test(text) && JSON.stringify(JSON.parse(text)) === text, 'result is plain JSON');
}

// ---- Property: IC in [-1, 1]
// Feature: backtest, Property 1: the Spearman Information_Coefficient is always between -1 and 1
fc.assert(fc.property(
  fc.array(fc.tuple(fc.double({ min: -1000, max: 1000, noNaN: true }), fc.double({ min: -1000, max: 1000, noNaN: true })), { minLength: 0, maxLength: 40 }),
  (pairs) => {
    const ic = spearman(pairs.map((p) => p[0]), pairs.map((p) => p[1]));
    return ic === null || (ic >= -1 && ic <= 1);
  }
), { numRuns: 200 });

// Feature: backtest, Property 2: analyse never emits an IC outside [-1, 1] on random score grids
fc.assert(fc.property(
  fc.array(fc.tuple(fc.integer({ min: 0, max: 8 }), fc.integer({ min: 0, max: 8 })), { minLength: 5, maxLength: 12 }),
  (pairs) => {
    const syms = pairs.map((_, i) => `P${i}`);
    const ser = Object.fromEntries(syms.map((s, i) => [s, growth(0.0001 * pairs[i][1])]));
    const g = { '2022-03-01': Object.fromEntries(syms.map((s, i) => [s, { usable: true, health: pairs[i][0] / 2, categories: {}, sleeves: {} }])) };
    const r = analyse({ grid: g, series: ser, groups: 5, fields: ['health'] });
    return r.components.every((c) => c.perDate.every((d) => d.ic === null || (d.ic >= -1 && d.ic <= 1)));
  }
), { numRuns: 100 });

if (fail) { console.log(`${fail} check(s) failed`); process.exit(1); }
console.log('backtest-signal-check: all checks passed');
