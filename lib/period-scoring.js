// Period scoring helpers.
//
// buildPastInput builds the Past_Input of one Period: the data passed to computeMetrics to score a
// past Period. It holds the saved Period_Records up to and including that Period (their raw statement
// values, as a fundamentals timeseries) plus the price at the Period end.
'use strict';

const DAY = 86400;

// '2025-09-28' -> unix seconds of the last second of that UTC day, or null.
function endOfDay(isoDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(isoDate || ''));
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3]) / 1000 + DAY - 1;
}

// Last close at or before asOf, or null.
function closeAt(chart, asOf) {
  const ts = chart?.timestamp;
  const close = chart?.indicators?.quote?.[0]?.close;
  if (!Array.isArray(ts) || !Array.isArray(close)) return null;
  let best = null;
  for (let i = 0; i < ts.length; i++) {
    if (ts[i] <= asOf && Number.isFinite(close[i]) && (best == null || ts[i] >= best.t)) best = { t: ts[i], c: close[i] };
  }
  return best ? best.c : null;
}

// Raw statement values of the saved records up to `periodEnd`, in the fundamentals-timeseries shape
//   { TypeName: { annual: [{date, value}], quarterly: [{date, value}] } }
// A field a record does not hold is left out, never written as 0.
function timeseriesUpTo(records, periodEnd) {
  const out = {};
  for (const rec of records) {
    if (!rec?.periodEnd || rec.periodEnd > periodEnd) continue;
    const kind = rec.kind === 'annual' ? 'annual' : rec.kind === 'quarterly' ? 'quarterly' : null;
    if (!kind) continue;
    for (const [name, value] of Object.entries(rec.raw || {})) {
      if (typeof value !== 'number' || !Number.isFinite(value)) continue;
      const t = (out[name] = out[name] || {});
      (t[kind] = t[kind] || []).push({ date: rec.periodEnd, value });
    }
  }
  for (const t of Object.values(out)) for (const kind of Object.keys(t)) t[kind].sort((a, b) => a.date.localeCompare(b.date));
  return out;
}

// base:    the symbol's price data { symbol, chart, index, fx, priceCurrency, financialCurrency, ... }
//          (for example `full` from buildFull). Its statements and key statistics are not used.
// records: saved Period_Records of the symbol (any order).
// period:  the Period key ('FY2025' or '2026-Q3') to build the input for.
// Returns { pastInput, asOf, periodEnd, price, computeOptions } or null when the period is not in `records`.
//   computeOptions = { asOf, noPublishLag: true } for computeMetrics: the statements of the Period itself
//   are in the input, so the publication delay that the history chart applies must not hide them.
function buildPastInput({ base, records, period }) {
  const list = Array.isArray(records) ? records : [];
  const rec = list.find((r) => r?.period === period);
  if (!rec) return null;
  const asOf = endOfDay(rec.periodEnd);
  if (asOf == null) return null;

  const fromChart = closeAt(base?.chart, asOf);
  const price = fromChart ?? (Number.isFinite(rec.price) ? rec.price : null);

  const pastInput = {
    ...(base || {}),
    summary: null, // live key statistics describe today, not the Period
    sectorPE: null,
    timeseries: timeseriesUpTo(list, rec.periodEnd)
  };
  // No price history in `base` but a saved price: a one-point chart so the Period-end price is available.
  if (fromChart == null && price != null) {
    pastInput.chart = {
      meta: { ...(base?.chart?.meta || {}), symbol: base?.symbol ?? rec.symbol },
      timestamp: [Math.floor(asOf)],
      indicators: { quote: [{ open: [price], high: [price], low: [price], close: [price], volume: [null] }] }
    };
  }
  return { pastInput, asOf, periodEnd: rec.periodEnd, price, computeOptions: { asOf, noPublishLag: true } };
}

// Peer values for one Period: { metricKey: [score value of each peer's saved Period_Record] }.
// peerRecords: Period_Records of the peers for the same calendar period.
function peerValuesFrom(peerRecords) {
  const out = {};
  for (const rec of peerRecords || []) {
    for (const [key, m] of Object.entries(rec?.metrics || {})) {
      const v = m?.scoreValue !== undefined ? m.scoreValue : m?.value;
      if (typeof v === 'number' && Number.isFinite(v)) (out[key] = out[key] || []).push(v);
    }
  }
  return out;
}

// Scores one Period. Returns { price, metrics, scores, methods, valueSource } for the Period_Record,
// or null when the Period cannot be built from `records`.
//   metricsModule: the loaded src/metrics.js (computeMetrics, resolveScore)
//   catalog:       data/metrics-catalog.json
//   peerRecords:   saved Period_Records of the peers for the same calendar period (may be empty)
// Method per metric: 'peer' (>= 5 peers have a value), 'fixed', 'hybrid' (worse of both) or 'info'.
function scorePeriod({ base, records, period, metricsModule, catalog, peerRecords }) {
  const built = buildPastInput({ base, records, period });
  if (!built) return null;
  const { computeMetrics, resolveScore } = metricsModule;
  const results = computeMetrics(built.pastInput, built.computeOptions);
  const peerValues = peerValuesFrom(peerRecords);
  const out = { price: built.price, metrics: {}, scores: {}, methods: {}, valueSource: {} };
  for (const cat of catalog.categories) {
    for (const def of cat.metrics) {
      const r = results[def.key];
      const { score, method } = resolveScore(def, r || { value: null }, peerValues);
      if (def.key in out.methods) {
        // Key duplicated across categories (e.g. epsGrowthYoY): the second category has its own
        // thresholds. Keep its score under '<categoryId>:<key>' when it differs from the first one;
        // readers use scores['<categoryId>:<key>'] ?? scores[key].
        if (r && r.value != null && score != null && score !== out.scores[def.key]) out.scores[`${cat.id}:${def.key}`] = score;
        continue;
      }
      if (method) out.methods[def.key] = method;
      if (!r || r.value == null) continue;
      const m = { value: r.value, display: r.display, period: r.period, source: r.source || 'self' };
      if (r.scoreValue != null) m.scoreValue = r.scoreValue;
      out.metrics[def.key] = m;
      out.valueSource[def.key] = m.source;
      if (score != null) out.scores[def.key] = score;
    }
  }
  return JSON.parse(JSON.stringify(out)); // plain JSON only (no undefined / NaN)
}

module.exports = { buildPastInput, scorePeriod, peerValuesFrom, timeseriesUpTo, closeAt, endOfDay };
