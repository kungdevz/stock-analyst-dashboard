// Signal_Diagnostics: do the score ranks predict forward returns?
//
// Pure. Input is a scored grid (lib/backtest/pit-score.js output) and daily price series
// (lib/backtest/prices.js toSeries output); output is plain JSON with no undefined, NaN or Infinity
// (a figure that cannot be computed is null and the reason is recorded).
'use strict';
const { lastCloseOnOrBefore } = require('./prices.js');
const { fieldValue } = require('./rules.js');

const DEFAULT_HORIZON_DAYS = 252; // trading days, about one year
const CALENDAR_PER_TRADING = 365 / 252;
const END_SLACK_DAYS = 5; // a series may end up to 5 calendar days before the Horizon end (weekend / holiday)
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
// Sample standard deviation, or null with fewer than 2 values.
function stdev(xs) {
  if (xs.length < 2) return null;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
}
const SLEEVE_LABELS = { 'sleeve:value': 'Value_Sleeve', 'sleeve:quality': 'Quality_Sleeve', 'sleeve:momentum': 'Momentum_Sleeve' };
const SLEEVE_FIELDS = Object.keys(SLEEVE_LABELS);
const SLEEVE_NOTE = 'A quality sleeve that does not beat the Benchmark on return but shows lower Group_Volatility or a smaller Group_Drawdown is still informative.';

function addDays(isoDate, days) {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}
// Horizon end (ISO date) for a Decision_Date: horizonDays trading days converted to calendar days.
function horizonEnd(decisionDate, horizonDays = DEFAULT_HORIZON_DAYS) {
  return addDays(decisionDate, Math.round(horizonDays * CALENDAR_PER_TRADING));
}

// Forward_Return = close at the Horizon end (last close on or before it) / close at the Decision_Date (last
// close on or before it) - 1, in the series' own currency. Returns { value, from, to } or { excluded: reason }.
function forwardReturn(series, decisionDate, horizonDays = DEFAULT_HORIZON_DAYS) {
  const start = lastCloseOnOrBefore(series, decisionDate);
  if (!start || !(start.close > 0)) return { excluded: 'no close on or before the Decision_Date' };
  const endDate = horizonEnd(decisionDate, horizonDays);
  const end = lastCloseOnOrBefore(series, endDate);
  if (!end) return { excluded: 'no close on or before the Horizon end' };
  const lastDate = series.dates[series.dates.length - 1];
  if (lastDate < addDays(endDate, -END_SLACK_DAYS)) return { excluded: 'price history ends before the Horizon end' };
  if (!finite(end.close)) return { excluded: 'no close on or before the Horizon end' };
  return { value: end.close / start.close - 1, from: start.date, to: end.date };
}

// Average ranks (ties share the mean rank), 1-based.
function ranks(xs) {
  const idx = xs.map((v, i) => i).sort((a, b) => xs[a] - xs[b] || a - b);
  const out = new Array(xs.length);
  for (let i = 0; i < idx.length;) {
    let j = i;
    while (j + 1 < idx.length && xs[idx[j + 1]] === xs[idx[i]]) j++;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[idx[k]] = r;
    i = j + 1;
  }
  return out;
}
// Spearman rank correlation in [-1, 1], or null with fewer than 2 pairs or no variation on one side.
function spearman(xs, ys) {
  if (!Array.isArray(xs) || xs.length !== ys.length || xs.length < 2) return null;
  const rx = ranks(xs), ry = ranks(ys);
  const mx = mean(rx), my = mean(ry);
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < rx.length; i++) {
    sxy += (rx[i] - mx) * (ry[i] - my);
    sxx += (rx[i] - mx) ** 2;
    syy += (ry[i] - my) ** 2;
  }
  if (sxx === 0 || syy === 0) return null;
  return Math.max(-1, Math.min(1, sxy / Math.sqrt(sxx * syy)));
}

// Splits items [{ symbol, score, ret }] into `groupCount` equal-count groups by score, lowest first (group 1 lowest).
// Ties on score break by symbol so the result is deterministic. Returns null when there are fewer items than groups.
function quantileGroups(items, groupCount = 5) {
  const n = items.length;
  if (!Number.isInteger(groupCount) || groupCount < 2 || n < groupCount) return null;
  const sorted = [...items].sort((a, b) => a.score - b.score || (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0));
  const groups = Array.from({ length: groupCount }, () => []);
  sorted.forEach((it, i) => groups[Math.floor((i * groupCount) / n)].push(it));
  return groups;
}

// Index_Benchmark forward return for a Decision_Date, or null when the index series cannot give one.
function benchmarkReturn(indexSeries, decisionDate, horizonDays) {
  if (!indexSeries) return null;
  const f = forwardReturn(indexSeries, decisionDate, horizonDays);
  return f.excluded ? null : f.value;
}

// Components analysed: the overall score and every category (from the catalog ids seen in the grid).
function defaultFields(grid) {
  const ids = new Set();
  for (const bySym of Object.values(grid)) for (const s of Object.values(bySym)) for (const id of Object.keys(s?.categories || {})) ids.add(id);
  return ['health', ...[...ids].sort().map((id) => `category:${id}`), ...SLEEVE_FIELDS];
}

// One Scored_Component over the whole grid.
function analyseComponent({ field, grid, dates, forward, bench, groupCount }) {
  const perDate = [], skipped = [];
  const groupReturns = Array.from({ length: groupCount }, () => []);
  const groupExBench = Array.from({ length: groupCount }, () => []);
  const groupCounts = Array.from({ length: groupCount }, () => []);
  const groupVol = Array.from({ length: groupCount }, () => []);
  const groupDd = Array.from({ length: groupCount }, () => []);
  for (const date of dates) {
    const items = [];
    for (const [symbol, s] of Object.entries(grid[date] || {})) {
      if (!s || s.usable === false) continue;
      const score = fieldValue(s, field);
      const f = forward[date]?.[symbol];
      if (score !== undefined && f && finite(f.value)) items.push({ symbol, score, ret: f.value });
    }
    const row = { date, count: items.length, ic: null, spread: null };
    if (items.length < 2) { skipped.push({ date, reason: 'fewer than 2 symbols with a score and a Forward_Return' }); perDate.push(row); continue; }
    row.ic = spearman(items.map((i) => i.score), items.map((i) => i.ret));
    if (row.ic === null) skipped.push({ date, reason: 'no variation in scores or returns, Information_Coefficient undefined' });
    const groups = quantileGroups(items, groupCount);
    if (!groups) skipped.push({ date, reason: `fewer symbols (${items.length}) than groups (${groupCount}), grouping skipped` });
    else {
      const means = groups.map((g) => mean(g.map((i) => i.ret)));
      row.spread = means[groupCount - 1] - means[0];
      means.forEach((m, g) => {
        groupReturns[g].push(m);
        groupCounts[g].push(groups[g].length);
        const rets = groups[g].map((i) => i.ret);
        const vol = stdev(rets);
        if (vol !== null) groupVol[g].push(vol);
        groupDd[g].push(Math.min(0, ...rets)); // most negative Forward_Return in the group (no group price path is passed in)
        if (bench[date] != null) groupExBench[g].push(m - bench[date]);
      });
    }
    perDate.push(row);
  }
  const ics = perDate.map((r) => r.ic).filter(finite);
  const spreads = perDate.map((r) => r.spread).filter(finite);
  return {
    name: field, field, label: SLEEVE_LABELS[field] || field,
    averageIC: mean(ics),
    icDates: ics.length,
    signalHitRate: spreads.length ? spreads.filter((s) => s > 0).length / spreads.length : null,
    topMinusBottom: mean(spreads),
    spreadDates: spreads.length,
    groups: groupReturns.map((rs, g) => ({ group: g + 1, meanReturn: mean(rs), exBenchmark: mean(groupExBench[g]), volatility: mean(groupVol[g]), drawdown: mean(groupDd[g]), dates: rs.length, avgCount: mean(groupCounts[g]) })),
    perDate,
    skipped
  };
}

// grid:    { 'YYYY-MM-DD': { SYMBOL: Point_In_Time_Score } } (scores of the Decision_Dates)
// series:  { SYMBOL: price series }       indexSeries: Index_Benchmark price series or null
// options: { horizonDays, groups, fields }  fields default to 'health' + every category
// Returns { horizonDays, groupCount, components: [...], exclusions: [{date, symbol, reason}], benchmark: {...}, note? }.
function analyse({ grid, series, indexSeries = null, horizonDays = DEFAULT_HORIZON_DAYS, groups = 5, fields } = {}) {
  const dates = Object.keys(grid || {}).sort();
  const forward = {}, bench = {}, exclusions = [];
  for (const date of dates) {
    forward[date] = {};
    bench[date] = benchmarkReturn(indexSeries, date, horizonDays);
    for (const symbol of Object.keys(grid[date] || {})) {
      const f = forwardReturn(series?.[symbol], date, horizonDays);
      if (f.excluded) exclusions.push({ date, symbol, reason: f.excluded });
      else forward[date][symbol] = f;
    }
  }
  const list = Array.isArray(fields) && fields.length ? fields : defaultFields(grid || {});
  const components = list.map((field) => analyseComponent({ field, grid: grid || {}, dates, forward, bench, groupCount: groups }));
  const benchVals = dates.map((d) => bench[d]).filter(finite);
  return JSON.parse(JSON.stringify({
    horizonDays, groupCount: groups, components, exclusions,
    drawdownMethod: 'most negative Forward_Return in the group, averaged over Decision_Dates',
    sleeveNote: SLEEVE_NOTE,
    benchmark: { dates: benchVals.length, meanReturn: mean(benchVals) },
    decisionDates: dates.length
  }));
}

module.exports = { SLEEVE_FIELDS, SLEEVE_LABELS, SLEEVE_NOTE, stdev, DEFAULT_HORIZON_DAYS, horizonEnd, forwardReturn, ranks, spearman, quantileGroups, benchmarkReturn, analyse };
