// Shared offline fixtures for the backtest engine tests (no network, no database). Not a test by itself.
import fs from 'node:fs';
import * as metrics from '../src/metrics.js';

export const catalog = JSON.parse(fs.readFileSync(new URL('../data/metrics-catalog.json', import.meta.url), 'utf8'));
export { metrics };

const DAY = 86400;
export const T0 = Date.UTC(2018, 0, 1) / 1000;
export const iso = (t) => new Date(t * 1000).toISOString().slice(0, 10);
export function weekdays(n, t0 = T0) { const out = []; for (let t = t0; out.length < n; t += DAY) { const wd = new Date(t * 1000).getUTCDay(); if (wd !== 0 && wd !== 6) out.push(t); } return out; }
export const TS = weekdays(1500);
export const chartOf = (closes, ts = TS, adjusted = true) => ({
  meta: { symbol: 'X', currency: 'USD' }, timestamp: ts,
  indicators: { quote: [{ close: closes, volume: closes.map(() => 1e6) }], ...(adjusted ? { adjclose: [{ adjclose: closes }] } : {}) }
});
export const closesFor = (k, n = TS.length) => Array.from({ length: n }, (_, i) => (50 + k * 7) * Math.pow(1 + 0.0003 + (k % 4) * 0.0001, i) * (1 + 0.06 * Math.sin(i / (18 + k) + k)));
const rec = (period, kind, periodEnd, k, scale = 1) => ({
  symbol: 'X', period, kind, periodEnd, revisedAt: null,
  raw: { GrossProfit: (30 + k) * scale, TotalRevenue: 100 * scale, NetIncome: (10 + k) * scale, OperatingIncome: (15 + k) * scale, TotalAssets: 200 * scale, StockholdersEquity: 90 * scale, OperatingCashFlow: (12 + k) * scale }
});
export const recordsFor = (k) => [
  ...[2017, 2018, 2019, 2020, 2021, 2022].map((y, j) => rec(`FY${y}`, 'annual', `${y}-12-31`, k + (j % 3), 1 + j * 0.05)),
  ...[2018, 2019, 2020, 2021, 2022, 2023].flatMap((y, j) => [['Q1', '03-31'], ['Q2', '06-30'], ['Q3', '09-30'], ['Q4', '12-31']].map(([q, md], m) => rec(`${y}-${q}`, 'quarterly', `${y}-${md}`, k + ((j + m) % 4), 1 + (j * 4 + m) * 0.01)))
];
export const symbolsOf = (n) => Array.from({ length: n }, (_, k) => `S${k}`);
export function dataFor(n, { withIndex = true, staticSyms = [] } = {}) {
  const inputs = Object.fromEntries(symbolsOf(n).map((s, k) => [s, { base: { symbol: s, chart: chartOf(closesFor(k)) }, records: recordsFor(k) }]));
  const charts = Object.fromEntries(staticSyms.map((s, k) => [s, chartOf(closesFor(20 + k).map((c) => c / 3))]));
  return { metrics, inputs, charts, indexChart: withIndex ? chartOf(closesFor(30).map((c) => c * 10)) : null };
}
// Loose coverage so the thin fixture statements still give usable scores.
export const baseConfig = (n, over = {}) => ({ market: 'US', universe: symbolsOf(n), minScoreCoverage: 0.05, ...over });
