// Backtest engine orchestrator. Pure: no network, no database, no file access.
//
//   runBacktest(runConfig, data)
//   data: {
//     metrics:    src/metrics.js module (computeMetrics, resolveScore), passed in by the caller,
//     inputs:     { SYMBOL: { base: { chart, ... }, records: [Period_Record] } }   the scored Universe,
//     charts:     { SYMBOL: chart }   price charts of Static_Sleeve symbols (not scored),
//     indexChart: chart of the Index_Benchmark (^GSPC for US, TDEX.BK for TH) or null
//   }
// Returns plain JSON (no undefined, NaN or Infinity). An invalid config returns { invalid: true, errors }.
// A `refused` verdict returns coverage, reasons and the disclaimer, and no performance figure.
'use strict';
const crypto = require('node:crypto');
const catalog = require('../../data/metrics-catalog.json');
const { validate } = require('./config.js');
const { GUARD, verdict, describe } = require('./guard.js');
const { Disclaimer_Text } = require('./disclaimer.js');
const { Non_Point_In_Time_List, Result_Notes, survivorNote, sampleSizeNote } = require('./limitations.js');
const { toSeries, buildCalendar, indexOnOrBefore, lastCloseOnOrBefore, executionDate } = require('./prices.js');
const { decisionDates: buildDecisionDates, firstIndexOnOrAfter } = require('./rebalance.js');
const { scoreUniverse } = require('./pit-score.js');
const signalLib = require('./signal.js');
const { simulate, costLadder } = require('./portfolio.js');
const { buyAndHold, indexBenchmark, INDEX_SYMBOL } = require('./benchmarks.js');
const stats = require('./stats.js');
const { timeWeightedCurve } = require('./contributions.js');
const { segmentRanges, splitDecisionDates, walkForwardWindows, withThreshold, primaryThresholdPath, WALK_FORWARD_GRID } = require('./splits.js');
const { fingerprint } = require('./fingerprint.js');

const SCHEMA = 1;
// Short fingerprint of the metric catalog this engine scores with; saved with every Run.
const CATALOG_VERSION = crypto.createHash('sha256').update(JSON.stringify(catalog)).digest('hex').slice(0, 12);
const PRICE_WARMUP_CLOSES = 252; // closes needed before the first Decision_Date: the 1-year momentum metrics
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

// Rejects undefined, NaN and Infinity anywhere in a value; returns the JSON round trip of it.
function assertPlainJson(value, path = 'result') {
  const bad = (why) => { throw new Error(`Backtest result is not plain JSON: ${why} at ${path}`); };
  if (value === undefined) bad('undefined');
  if (typeof value === 'number' && !Number.isFinite(value)) bad(String(value));
  if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') bad(typeof value);
  if (Array.isArray(value)) value.forEach((v, i) => assertPlainJson(v, `${path}[${i}]`));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) assertPlainJson(v, `${path}.${k}`);
  return JSON.parse(JSON.stringify(value));
}

const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const clip = (series, to) => {
  if (!to || !series.dates.length || series.dates[series.dates.length - 1] <= to) return series;
  const n = indexOnOrBefore(series.dates, to) + 1;
  return { ...series, dates: series.dates.slice(0, n), closes: series.closes.slice(0, n) };
};

// Why a stock never got a usable score, in plain words.
function excludedReasonFor({ hasPrices, records, minScoreCoverage }) {
  if (!hasPrices) return 'no daily prices were loaded for this stock';
  if (!records) return 'no saved financial statements for this stock (run npm run capture)';
  return `no rebalance date had enough data: a score needs at least ${Math.round(minScoreCoverage * 100)}% of the metrics, and statements only count 75 days after a year end or 50 days after a quarter end`;
}

// When a Run is refused, what most likely caused it and what to do next. Checked from the most basic cause.
function diagnose({ coverage, config, minScoreCoverage }) {
  const per = coverage.perSymbol || [];
  if (!per.length) return 'No stocks were included in the run. Choose stocks, or save statement history first with npm run capture.';
  if (per.every((s) => s.priceFrom == null)) return 'No daily prices were loaded for these stocks, so nothing could be scored. Check the symbols and that Yahoo is reachable.';
  if (per.every((s) => !s.fy && !s.quarters)) {
    return 'No saved financial statements were found for these stocks, so no score could be computed. ' +
      'Add the stocks to your watchlist (the star on the dashboard) and run npm run capture: it saves the statements Yahoo provides (about 4 fiscal years and 5 quarters) for your watchlist and each stock\'s peers. Then run the backtest again.';
  }
  const w = coverage.warmup;
  if (w && (!w.firstEligibleDate || (config.to && w.firstEligibleDate > config.to))) {
    return `The date range is too short: the first ${w.closesNeeded} trading days of prices are used to start the price indicators, which leaves no rebalance date. Use an earlier start date or a longer range.`;
  }
  return `Scores could not be computed on enough rebalance dates. A score needs at least ${Math.round(minScoreCoverage * 100)}% of the metrics to have a value, and statements only count 75 days after a year end or 50 days after a quarter end. ` +
    'With today\'s short statement history (about 4 years), use a date range in recent years, use more frequent rebalancing, or lower the minimum score coverage.';
}

function buildCoverage({ universe, series, inputs, usableBySymbol, usableDates, counts, warmup, minSymbols, minScoreCoverage }) {
  const perSymbol = universe.map((symbol) => {
    const s = series[symbol], recs = inputs[symbol]?.records || [];
    const u = usableBySymbol[symbol] || [];
    const row = {
      symbol, priceFrom: s.dates[0] ?? null, priceTo: s.dates[s.dates.length - 1] ?? null,
      fy: recs.filter((r) => r.kind === 'annual').length, quarters: recs.filter((r) => r.kind === 'quarterly').length,
      firstUsable: u[0] ?? null, lastUsable: u[u.length - 1] ?? null, usableCount: u.length
    };
    if (!u.length) row.excludedReason = excludedReasonFor({ hasPrices: s.dates.length > 0, records: recs.length, minScoreCoverage });
    return row;
  });
  const ok = counts.filter((c) => c.count >= minSymbols).map((c) => c.date);
  return {
    perSymbol,
    window: { firstDate: ok[0] ?? null, lastDate: ok[ok.length - 1] ?? null, minSymbols },
    usableDecisionDates: usableDates.length,
    warmup
  };
}

function signalSection({ grid, series, indexSeries, config, universeSize }) {
  if (universeSize < GUARD.groupCount || universeSize < config.groups) {
    return { skipped: 'universe too small for a cross-section' };
  }
  if (!Object.keys(grid).length) return { skipped: 'no Decision_Date with a usable score' };
  const sig = signalLib.analyse({ grid, series, indexSeries, horizonDays: config.horizonDays, groups: config.groups });
  const health = sig.components.find((c) => c.name === 'health');
  const sleeves = {};
  for (const c of sig.components) if (signalLib.SLEEVE_LABELS[c.name]) sleeves[signalLib.SLEEVE_LABELS[c.name]] = c.averageIC;
  const summary = { averageIC: health?.averageIC ?? null, topMinusBottom: health?.topMinusBottom ?? null, signalHitRate: health?.signalHitRate ?? null, sleeves };
  if (finite(summary.averageIC) && summary.averageIC <= 0) {
    sig.note = 'The score showed no forward-return signal over this Universe and period, so the strategy result is likely noise.';
  }
  sig.summary = summary;
  return sig;
}

// Walk-forward (Requirement 9.5-9.8): tune the Entry threshold on each training window, apply it to the
// following test window, report the stitched test windows only. Training uses only dates before the test window.
function walkForward({ config, simSeries, scores, dates }) {
  const w = walkForwardWindows(dates);
  if (w.refused) return { refused: w.reason, missing: w.missing };
  const st = config.strategy;
  if (!withThreshold(st.entry, st.exit, WALK_FORWARD_GRID[0]) || !primaryThresholdPath(st.entry)) {
    return { refused: 'the Entry_Rule has no numeric Primary_Threshold to tune' };
  }
  const withRules = (rules) => ({ ...config, strategy: { ...config.strategy, entry: rules.entry, exit: rules.exit } });
  const retBetween = (run, from, to) => {
    const s = stats.summarise({ run, from, to, riskFree: config.riskFree, seed: config.seed });
    return s.empty ? null : s.timeWeightedReturn;
  };
  const windows = [];
  let stitched = 1, used = 0;
  w.windows.forEach((win, k) => {
    const testStart = win.test[0];
    let best = null;
    for (const value of WALK_FORWARD_GRID) {
      const rules = withThreshold(st.entry, st.exit, value);
      const run = simulate({ config: withRules(rules), series: simSeries, scores, decisionDates: win.train });
      if (!run.equityCurve.length) continue;
      const before = run.equityCurve.filter((c) => c.date < testStart).map((c) => c.date);
      const r = before.length > 1 ? retBetween(run, before[0], before[before.length - 1]) : null;
      if (finite(r) && (!best || r > best.trainReturn)) best = { value, rules, trainReturn: r };
    }
    if (!best) { windows.push({ train: [win.train[0], win.train[win.train.length - 1]], test: [testStart, win.test[win.test.length - 1]], skipped: 'no training result' }); return; }
    const next = w.windows[k + 1];
    const run = simulate({ config: withRules(best.rules), series: simSeries, scores, decisionDates: win.test });
    const end = next ? run.equityCurve.filter((c) => c.date < next.test[0]).map((c) => c.date).pop() : run.endDate;
    const r = run.equityCurve.length ? retBetween(run, run.startDate, end) : null;
    windows.push({ train: [win.train[0], win.train[win.train.length - 1]], test: [testStart, win.test[win.test.length - 1]], chosenEntryThreshold: best.value, trainReturn: best.trainReturn, testReturn: r });
    if (finite(r)) { stitched *= 1 + r; used++; }
  });
  return { refused: false, grid: [...WALK_FORWARD_GRID], windows, stitchedReturn: used ? stitched - 1 : null, note: 'Only the test windows are stitched; each test window starts a fresh portfolio.' };
}

// The shared first half of a Run: series, Decision_Dates, scores, coverage and the Data_Guard input.
// completedTrades is 0 here: trades are only known after the simulation. Used by runBacktest and preflight.
function prepare(config, data) {
  const st = config.strategy;
  const d = data || {};
  const inputs = d.inputs || {};
  const universe = [...config.universe];
  const metricsModule = d.metrics;
  if (!metricsModule || typeof metricsModule.computeMetrics !== 'function') throw new Error('runBacktest needs data.metrics (the src/metrics.js module)');

  // ---- series
  const indexSymbol = INDEX_SYMBOL[config.market];
  const series = {};
  for (const s of universe) series[s] = toSeries(inputs[s]?.base?.chart);
  const staticSyms = Object.keys(st.staticSleeve).filter((s) => !universe.includes(s));
  for (const s of staticSyms) series[s] = toSeries(d.charts?.[s]);
  const indexSeries = d.indexChart ? toSeries(d.indexChart) : null;
  const simSeries = {};
  for (const s of [...universe, ...staticSyms]) simSeries[s] = clip(series[s], config.to);

  // ---- Decision_Dates
  const calendar = buildCalendar(universe.map((s) => simSeries[s])).filter((x) => !config.to || x <= config.to);
  const warmCloses = Math.max(PRICE_WARMUP_CLOSES, st.weighting.method === 'inverse-vol' ? st.weighting.volWindow + 1 : 0);
  const warmIdx = Math.min(calendar.length, warmCloses);
  const fromIdx = config.from ? Math.max(0, firstIndexOnOrAfter(calendar, config.from)) : 0;
  const firstIdx = config.from && firstIndexOnOrAfter(calendar, config.from) < 0 ? calendar.length : Math.max(warmIdx, fromIdx);
  const warmup = { reason: 'insufficient price warm-up', closesNeeded: warmCloses, firstEligibleDate: calendar[firstIdx] ?? null, excludedTradingDays: Math.min(firstIdx, calendar.length) };
  const candidates = firstIdx < calendar.length ? buildDecisionDates(calendar, st.rebalance, { firstUsableIndex: firstIdx }) : [];

  // ---- score the grid once
  const inputsByDate = {};
  for (const s of universe) {
    const base = { symbol: s, ...(inputs[s]?.base || {}) };
    if (!base.index && d.indexChart) base.index = { symbol: indexSymbol, chart: d.indexChart };
    inputsByDate[s] = { base, records: inputs[s]?.records || [] };
  }
  const scores = {}, usableBySymbol = {}, counts = [];
  for (const date of candidates) {
    const day = scoreUniverse({ inputs: inputsByDate, date, metricsModule, catalog, minCoverage: config.minScoreCoverage });
    const exec = executionDate(calendar, date, st.executionLag);
    const priced = (s) => !!exec && series[s].dates.length > 0 && exec <= series[s].dates[series[s].dates.length - 1] && !!lastCloseOnOrBefore(series[s], exec);
    const usable = universe.filter((s) => day[s]?.usable && priced(s));
    scores[date] = day;
    counts.push({ date, count: usable.length });
    for (const s of usable) (usableBySymbol[s] = usableBySymbol[s] || []).push(date);
  }
  const usableDates = counts.filter((c) => c.count > 0).map((c) => c.date);
  const decisionDates = usableDates;
  const split = splitDecisionDates(decisionDates, config.split.outOfSampleShare);
  const spanYears = decisionDates.length ? (Date.parse(calendar[calendar.length - 1]) - Date.parse(decisionDates[0])) / 86400000 / 365.25 : 0;
  const minSymbols = Math.min(GUARD.refuse.medianUsableSymbols, universe.length);
  const coverage = buildCoverage({ universe, series, inputs, usableBySymbol, usableDates, counts, warmup, minSymbols, minScoreCoverage: config.minScoreCoverage });
  const guardIn = {
    usableDecisionDates: usableDates.length,
    medianUsableSymbols: median(counts.filter((c) => c.count > 0).map((c) => c.count)),
    symbolsWithScore: Object.keys(usableBySymbol).length,
    spanYears, oosDecisionDates: split.outOfSample.length, universeSize: universe.length, completedTrades: 0
  };
  return { d, universe, series, indexSeries, simSeries, scores, usableDates, decisionDates, coverage, guardIn };
}

const THIN_HINT = 'You can run it anyway, but the result will be marked Low confidence: treat it as an illustration, not evidence. ' +
  'More stocks, a longer date range or more frequent rebalancing give a more reliable result.';

// Readiness check before a Run (Requirement 29): predicts the Verdict from the data alone.
// No simulation, nothing saved, not a trial. The trade-count condition is left out (trades are unknown before a run).
//   blocked: the Run would be refused; thin: it would be low-confidence; ready: no data problem was found.
function preflight(runConfig, data) {
  const checked = validate(runConfig);
  if (!checked.valid) return { valid: false, errors: checked.errors };
  const config = checked.config;
  const { coverage, guardIn } = prepare(config, data);
  const pre = verdict(guardIn);
  let readiness;
  if (pre.level === 'refused') readiness = { level: 'blocked', reasons: pre.reasons, hint: diagnose({ coverage, config, minScoreCoverage: config.minScoreCoverage }) };
  else {
    const lows = pre.reasons.filter((r) => r.name !== 'completedTrades');
    readiness = lows.length ? { level: 'thin', reasons: lows, hint: THIN_HINT } : { level: 'ready', reasons: [] };
  }
  return assertPlainJson({ valid: true, catalogVersion: CATALOG_VERSION, readiness, coverage, universe: config.universe });
}

function runBacktest(runConfig, data) {
  const checked = validate(runConfig);
  if (!checked.valid) return { invalid: true, errors: checked.errors };
  const config = checked.config;
  const st = config.strategy;
  const { d, universe, series, indexSeries, simSeries, scores, usableDates, decisionDates, coverage, guardIn } = prepare(config, data);

  const head = {
    schema: SCHEMA, catalogVersion: CATALOG_VERSION, config, disclaimer: Disclaimer_Text, nonPointInTime: [...Non_Point_In_Time_List],
    notes: [survivorNote(universe.length), Result_Notes.outOfSample, ...(config.market === 'TH' ? [Result_Notes.proxyIndex] : [])],
    coverage, fingerprint: fingerprint(d), seed: config.seed, trialCount: 1
  };
  const pre = verdict(guardIn);
  if (pre.level === 'refused') return assertPlainJson({ ...head, verdict: { ...pre, hint: diagnose({ coverage, config, minScoreCoverage: config.minScoreCoverage }) } });

  // ---- signal, then strategy on the same scores
  const grid = {};
  for (const date of decisionDates) {
    const day = {};
    for (const s of universe) if (scores[date][s]?.usable) day[s] = scores[date][s];
    grid[date] = day;
  }
  const signal = signalSection({ grid, series, indexSeries, config, universeSize: universe.length });
  const args = { config, series: simSeries, scores, decisionDates };
  const run = simulate(args);
  if (!run.equityCurve.length) return assertPlainJson({ ...head, verdict: { level: 'refused', reasons: [describe('refused', { name: 'usableDecisionDates', value: 0, limit: GUARD.refuse.usableDecisionDates })], hint: diagnose({ coverage, config, minScoreCoverage: config.minScoreCoverage }) } });
  const ladder = costLadder(args);
  const calDates = run.equityCurve.map((c) => c.date);
  const firstExecution = run.decisions[0]?.executionDate;
  const buyHold = buyAndHold({ config, series: simSeries, universe, startDate: run.startDate, endDate: run.endDate, firstExecution, calendar: calDates });
  const index = indexBenchmark({ config, indexSeries, market: config.market, startDate: run.startDate, endDate: run.endDate, firstExecution, calendar: calDates });

  const ranges = segmentRanges(calDates, decisionDates, config.split.outOfSampleShare);
  const seg = (r, boundaries) => stats.summarise({ run, buyHold, index, from: r.from, to: r.to, boundaries, riskFree: config.riskFree, seed: config.seed });
  const segments = {
    all: seg(ranges.all, decisionDates),
    inSample: ranges.inSample ? seg(ranges.inSample, ranges.inSample.decisionDates) : { empty: true, reason: ranges.reason },
    outOfSample: ranges.outOfSample ? seg(ranges.outOfSample, ranges.outOfSample.decisionDates) : { empty: true, reason: ranges.reason }
  };
  const benchSeg = (bench, r) => (r ? stats.benchmarkSummary({ bench, index, from: r.from, to: r.to, riskFree: config.riskFree }) : { omitted: ranges.reason });
  const benchmarks = {
    buyHold: { all: benchSeg(buyHold, ranges.all), inSample: benchSeg(buyHold, ranges.inSample), outOfSample: benchSeg(buyHold, ranges.outOfSample) },
    index: { symbol: index.symbol ?? null, ...(index.omitted ? { omitted: index.omitted } : { note: index.note ?? null, all: benchSeg(index, ranges.all), inSample: benchSeg(index, ranges.inSample), outOfSample: benchSeg(index, ranges.outOfSample) }) }
  };
  const unitOf = (rows) => ({ dates: rows.map((r) => r.date), unit: timeWeightedCurve(rows).unit });
  const excess = (bench) => {
    if (!bench?.equityCurve) return null;
    const a = unitOf(run.equityCurve), b = unitOf(bench.equityCurve);
    const sp = stats.periodReturns(a.dates, a.unit, decisionDates), bp = stats.periodReturns(b.dates, b.unit, decisionDates);
    return sp.slice(0, Math.min(sp.length, bp.length)).map((p, i) => ({ from: p.from, to: p.to, excess: p.ret - bp[i].ret }));
  };

  const totals = segments.all;
  const verdictIn = { ...guardIn, completedTrades: totals.trades ?? 0 };
  const final = verdict(verdictIn);
  const sample = sampleSizeNote({ decisionDates: usableDates.length, symbols: universe.length, trades: totals.trades ?? 0 });
  const strategy = {
    segments,
    equityCurves: { strategy: run.equityCurve, buyHold: buyHold.equityCurve ?? null, index: index.equityCurve ?? null },
    benchmarks,
    excessPerPeriod: { buyHold: excess(buyHold), index: excess(index) },
    trades: run.trades, staticSleeve: st.staticSleeve, contributions: run.contributions,
    allocationSeries: run.allocationSeries, sleeveContribution: run.sleeveContribution,
    costs: { paid: run.costs.paid, paidPctOfStart: run.costs.paidPctOfStart, ...ladder, turnoverPerYear: run.turnoverPerYear },
    decisions: run.decisions, skipped: run.skipped, incomplete: run.incomplete, strategyNotes: run.notes,
    dividendsMissing: run.dividendsMissing,
    riskFree: config.riskFree, moneyWeightedReturn: run.moneyWeightedReturn
  };
  if (config.walkForward) strategy.walkForward = walkForward({ config, simSeries, scores, dates: decisionDates });
  return assertPlainJson({
    ...head, notes: [...head.notes, sample],
    verdict: final,
    sample: { decisionDates: usableDates.length, symbols: universe.length, trades: totals.trades ?? 0 },
    signal, strategy
  });
}

module.exports = { runBacktest, preflight, assertPlainJson, SCHEMA, CATALOG_VERSION, PRICE_WARMUP_CLOSES };
