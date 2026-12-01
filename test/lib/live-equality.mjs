// Capture path vs live dashboard (task 7.4, Requirement 10.6).
// Scores the newest Period through the Capture_Job path (normalisePeriods -> scorePeriod) and compares
// its category scores with buildStockData on the same data cut at the Period end.
// Yahoo key statistics describe today and are not stored per Period, so the live side runs without
// them; metrics with source 'yahoo-estimate' are left out of both sides.
import { createRequire } from 'node:module';
import * as metricsModule from '../../src/metrics.js';
const require = createRequire(import.meta.url);
const { normalisePeriods } = require('../../lib/sources/yahoo-periods');
const { scorePeriod, endOfDay } = require('../../lib/period-scoring');

const round1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);

// Chart cut at asOf (unix seconds); the live price is the last remaining close.
function cutChart(chart, asOf) {
  if (!chart?.timestamp) return chart;
  const keep = [];
  chart.timestamp.forEach((t, i) => { if (t <= asOf) keep.push(i); });
  const q = chart.indicators?.quote?.[0] || {};
  const pick = (a) => (Array.isArray(a) ? keep.map((i) => a[i]) : a);
  const quote = { open: pick(q.open), high: pick(q.high), low: pick(q.low), close: pick(q.close), volume: pick(q.volume) };
  const lastClose = quote.close?.filter(Number.isFinite).at(-1);
  return {
    ...chart,
    meta: { ...(chart.meta || {}), ...(lastClose != null ? { regularMarketPrice: lastClose } : {}) },
    timestamp: keep.map((i) => chart.timestamp[i]),
    indicators: { ...(chart.indicators || {}), quote: [quote] }
  };
}

// Returns { period, mismatches: [{ category, live, captured }], compared } for one symbol's `full` data.
export function compareNewestPeriod(full, catalog) {
  const records = normalisePeriods(full.timeseries || {});
  const newest = records.at(-1);
  if (!newest) return { period: null, mismatches: [], compared: 0 };
  const asOf = endOfDay(newest.periodEnd);

  const captured = scorePeriod({ base: full, records, period: newest.period, metricsModule, catalog, peerRecords: [] });
  const liveFull = {
    ...full, summary: null, sectorPE: null,
    chart: cutChart(full.chart, asOf),
    index: full.index ? { ...full.index, chart: cutChart(full.index.chart, asOf) } : full.index
  };
  const live = metricsModule.buildStockData(liveFull, catalog);

  const mismatches = [];
  let compared = 0;
  for (const cat of live.categories) {
    const liveScores = cat.metrics.filter((m) => m.score != null && m.source !== 'yahoo-estimate').map((m) => m.score);
    const def = catalog.categories.find((c) => c.id === cat.id);
    const capScores = def.metrics
      .map((d) => captured.scores[`${cat.id}:${d.key}`] ?? captured.scores[d.key])
      .filter((s, i) => s != null && captured.valueSource[def.metrics[i].key] !== 'yahoo-estimate');
    const a = round1(avg(liveScores)), b = round1(avg(capScores));
    if (a != null || b != null) compared++;
    if (a !== b) mismatches.push({ category: cat.category, live: a, captured: b });
  }
  return { period: newest.period, mismatches, compared };
}


