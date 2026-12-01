// Statistics for the equity curves. Pure. Every ratio is computed on the Time_Weighted_Return (unit-value)
// curve so a deposit cannot mask a drawdown. A figure that cannot be computed is null, never NaN or Infinity.
'use strict';
const { timeWeightedCurve, moneyWeightedReturn } = require('./contributions.js');
const { createRng } = require('./rng.js');

const TRADING_DAYS = 252;
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v) => (finite(v) ? v : null);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
function sd(xs) {
  if (xs.length < 2) return null;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
}
const spanYears = (a, b) => (Date.parse(b) - Date.parse(a)) / 86400000 / 365;

// Largest peak-to-trough fall of a unit curve, a fraction in [-1, 0].
function maxDrawdown(unit) {
  let peak = -Infinity, worst = 0;
  for (const u of unit) {
    if (!finite(u)) continue;
    if (u > peak) peak = u;
    if (peak > 0) worst = Math.min(worst, u / peak - 1);
  }
  return Math.max(-1, Math.min(0, worst));
}

// Daily returns of two unit curves on their common dates: { a: [], b: [] }.
function pairedReturns(datesA, unitA, datesB, unitB) {
  const mb = new Map(datesB.map((d, i) => [d, unitB[i]]));
  const common = datesA.map((d, i) => ({ d, a: unitA[i], b: mb.get(d) })).filter((x) => finite(x.a) && finite(x.b));
  const a = [], b = [];
  for (let i = 1; i < common.length; i++) {
    if (common[i - 1].a > 0 && common[i - 1].b > 0) { a.push(common[i].a / common[i - 1].a - 1); b.push(common[i].b / common[i - 1].b - 1); }
  }
  return { a, b };
}

// Ratios of one unit curve, optionally against an index unit curve.
//   curve: { dates, unit }   index: { dates, unit } | null
function ratios(curve, { riskFree = 0, index = null } = {}) {
  const { dates, unit } = curve;
  const out = { totalReturn: null, annualReturn: null, cagr: null, annualVol: null, maxDrawdown: 0, sharpe: null, sortino: null, calmar: null, beta: null, alpha: null, trackingError: null, informationRatio: null };
  if (!unit.length) return out;
  out.totalReturn = num(unit[unit.length - 1] / unit[0] - 1);
  const years = spanYears(dates[0], dates[dates.length - 1]);
  if (years >= 1 && unit[unit.length - 1] > 0) out.annualReturn = num(Math.pow(unit[unit.length - 1] / unit[0], 1 / years) - 1);
  out.cagr = out.annualReturn;
  out.maxDrawdown = maxDrawdown(unit);
  const r = [];
  for (let i = 1; i < unit.length; i++) r.push(unit[i - 1] > 0 ? unit[i] / unit[i - 1] - 1 : 0);
  const rf = riskFree / TRADING_DAYS;
  const vol = sd(r);
  if (vol !== null) out.annualVol = num(vol * Math.sqrt(TRADING_DAYS));
  if (vol > 0) out.sharpe = num(((mean(r) - rf) * TRADING_DAYS) / (vol * Math.sqrt(TRADING_DAYS)));
  const dd = r.length ? Math.sqrt(mean(r.map((x) => Math.min(0, x - rf) ** 2))) : 0;
  if (dd > 0) out.sortino = num(((mean(r) - rf) * TRADING_DAYS) / (dd * Math.sqrt(TRADING_DAYS)));
  if (out.cagr !== null && out.maxDrawdown < 0) out.calmar = num(out.cagr / Math.abs(out.maxDrawdown));
  if (index) {
    const p = pairedReturns(dates, unit, index.dates, index.unit);
    if (p.a.length >= 2) {
      const vi = sd(p.b);
      if (vi > 0) {
        const mA = mean(p.a), mB = mean(p.b);
        const cov = p.a.reduce((s, x, i) => s + (x - mA) * (p.b[i] - mB), 0) / (p.a.length - 1);
        out.beta = num(cov / (vi * vi));
        if (out.beta !== null) out.alpha = num((mA - rf - out.beta * (mB - rf)) * TRADING_DAYS);
      }
      const diff = p.a.map((x, i) => x - p.b[i]);
      const te = sd(diff);
      if (te !== null) out.trackingError = num(te * Math.sqrt(TRADING_DAYS));
      if (te > 0) out.informationRatio = num((mean(diff) * TRADING_DAYS) / (te * Math.sqrt(TRADING_DAYS)));
    }
  }
  return out;
}

// Trade figures. Completed trades only for the hit rate and averages; open trades are counted apart.
function tradeStats(trades) {
  const done = (trades || []).filter((t) => !t.open), open = (trades || []).filter((t) => t.open);
  const days = done.map((t) => (Date.parse(t.exitDate) - Date.parse(t.entryDate)) / 86400000).filter(finite);
  return {
    trades: done.length, openTrades: open.length,
    hitRate: done.length ? done.filter((t) => t.netReturn > 0).length / done.length : null,
    avgNetReturn: done.length ? num(mean(done.map((t) => t.netReturn))) : null,
    avgHoldingDays: days.length ? mean(days) : null
  };
}

// 95% percentile bootstrap interval of the mean. Seeded, so the same input gives the same interval.
function bootstrapCI(values, { seed = 12345, iterations = 1000, level = 0.95 } = {}) {
  const xs = (values || []).filter(finite);
  if (xs.length < 2) return { interval: null, reason: 'fewer than 2 rebalance periods' };
  const rng = createRng(seed);
  const means = [];
  for (let b = 0; b < iterations; b++) {
    let s = 0;
    for (let i = 0; i < xs.length; i++) s += xs[rng.int(xs.length)];
    means.push(s / xs.length);
  }
  means.sort((a, b) => a - b);
  const lo = means[Math.floor(((1 - level) / 2) * (iterations - 1))], hi = means[Math.ceil((1 - (1 - level) / 2) * (iterations - 1))];
  return { interval: { low: lo, high: hi, level, mean: mean(xs), periods: xs.length }, reason: null };
}

// Return of a unit curve between consecutive boundary dates (the last boundary is the curve's last date).
function periodReturns(dates, unit, boundaries) {
  const pts = [...new Set([...(boundaries || []).filter((b) => b >= dates[0] && b <= dates[dates.length - 1]), dates[dates.length - 1]])].sort();
  const at = (d) => { let lo = 0, hi = dates.length; while (lo < hi) { const m = (lo + hi) >> 1; if (dates[m] <= d) lo = m + 1; else hi = m; } return Math.max(0, lo - 1); };
  const out = [];
  for (let k = 0; k + 1 < pts.length; k++) {
    const a = unit[at(pts[k])], b = unit[at(pts[k + 1])];
    if (a > 0) out.push({ from: pts[k], to: pts[k + 1], ret: b / a - 1 });
  }
  return out;
}

const sliceCurve = (curve, from, to) => (curve || []).filter((c) => (!from || c.date >= from) && (!to || c.date <= to));
const curveOf = (rows) => { const t = timeWeightedCurve(rows); return { dates: rows.map((r) => r.date), unit: t.unit }; };

// Figures of Requirement 10 for one segment ({ from, to } inclusive; omit for the whole run).
//   run:  { equityCurve, trades, contributions }  (portfolio.simulate result)
//   buyHold, index: benchmark results ({ equityCurve, contributions } or { omitted })
//   opts: { from, to, boundaries: Decision_Dates, riskFree, seed }
function summarise({ run, buyHold = null, index = null, from = null, to = null, boundaries = [], riskFree = 0, seed = 12345 }) {
  const rows = sliceCurve(run.equityCurve, from, to);
  if (rows.length < 2) return { empty: true, reason: 'fewer than 2 daily points in this segment' };
  const c = curveOf(rows);
  const idxRows = index?.equityCurve ? sliceCurve(index.equityCurve, from, to) : null;
  const bhRows = buyHold?.equityCurve ? sliceCurve(buyHold.equityCurve, from, to) : null;
  const idxCurve = idxRows && idxRows.length > 1 ? curveOf(idxRows) : null;
  const bhCurve = bhRows && bhRows.length > 1 ? curveOf(bhRows) : null;
  const rs = ratios(c, { riskFree, index: idxCurve });
  const first = rows[0], last = rows[rows.length - 1];
  const trades = (run.trades || []).filter((t) => (!from || t.entryDate >= from) && (!to || t.entryDate <= to));
  const flows = [{ date: first.date, amount: first.equity }, ...(run.contributions || []).filter((x) => x.date > first.date && (!to || x.date <= to)).map((x) => ({ date: x.date, amount: x.amount }))];
  const seg = {
    ...rs, ...tradeStats(trades), finalEquity: last.equity, riskFree,
    timeWeightedReturn: rs.totalReturn, moneyWeightedReturn: num(moneyWeightedReturn(flows, last.equity, last.date)),
    exReturnVsBuyHold: bhCurve ? num(rs.totalReturn - (bhCurve.unit[bhCurve.unit.length - 1] / bhCurve.unit[0] - 1)) : null,
    exReturnVsIndex: idxCurve ? num(rs.totalReturn - (idxCurve.unit[idxCurve.unit.length - 1] / idxCurve.unit[0] - 1)) : null,
    confidenceInterval: null, confidenceIntervalReason: null
  };
  if (bhCurve) {
    const s = periodReturns(c.dates, c.unit, boundaries), b = periodReturns(bhCurve.dates, bhCurve.unit, boundaries);
    const n = Math.min(s.length, b.length);
    const excess = [];
    for (let i = 0; i < n; i++) excess.push(s[i].ret - b[i].ret);
    const ci = bootstrapCI(excess, { seed });
    seg.confidenceInterval = ci.interval; seg.confidenceIntervalReason = ci.reason;
  } else seg.confidenceIntervalReason = 'no Buy_And_Hold_Benchmark to compare with';
  return JSON.parse(JSON.stringify(seg));
}

// Ratios of a benchmark curve over the whole run (or a segment), for the side-by-side figures.
function benchmarkSummary({ bench, index = null, from = null, to = null, riskFree = 0 }) {
  if (!bench || bench.omitted || !bench.equityCurve) return { omitted: bench?.omitted || 'no benchmark' };
  const rows = sliceCurve(bench.equityCurve, from, to);
  if (rows.length < 2) return { omitted: 'fewer than 2 daily points in this segment' };
  const idxRows = index?.equityCurve ? sliceCurve(index.equityCurve, from, to) : null;
  const rs = ratios(curveOf(rows), { riskFree, index: idxRows && idxRows.length > 1 ? curveOf(idxRows) : null });
  const first = rows[0], last = rows[rows.length - 1];
  const flows = [{ date: first.date, amount: first.equity }, ...(bench.contributions || []).filter((x) => x.date > first.date && (!to || x.date <= to))];
  return JSON.parse(JSON.stringify({ ...rs, finalEquity: last.equity, timeWeightedReturn: rs.totalReturn, moneyWeightedReturn: num(moneyWeightedReturn(flows, last.equity, last.date)) }));
}

module.exports = { TRADING_DAYS, mean, sd, maxDrawdown, pairedReturns, ratios, tradeStats, bootstrapCI, periodReturns, sliceCurve, summarise, benchmarkSummary };
