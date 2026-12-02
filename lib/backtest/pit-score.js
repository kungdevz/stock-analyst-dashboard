// Point_In_Time_Score: the score of a symbol on a Decision_Date, from data that existed on that date.
//
// Pure: no network, no database. The metrics engine (src/metrics.js) and the catalog are passed in, as
// lib/period-scoring.js does, so no metric formula or threshold lives here. Input shaping reuses
// lib/period-scoring.js (timeseriesUpTo, closeAt, endOfDay).
//
// Point-in-time rules:
//  - prices: only closes dated on or before the Decision_Date reach computeMetrics;
//  - statements: only Period_Records with periodEnd <= date reach computeMetrics, which then applies the
//    Publish_Lag (periodEnd + lag <= date), because noPublishLag is NOT set;
//  - summary, sectorPE and analyst fields are null; relativePeVsSector is liveOnly and resolves to 'info';
//  - the `scores` stored in a Period_Record are never read.
'use strict';
const { timeseriesUpTo, endOfDay } = require('../period-scoring.js');

const SLEEVE_CATEGORIES = { value: ['relative-value'], quality: ['profitability', 'cash-flow'], momentum: ['price-momentum'] };
const round1 = (x) => Math.round(x * 10) / 10;
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

// Chart cut to closes on or before asOf (unix seconds).
function truncateChart(chart, asOf) {
  const ts = chart?.timestamp;
  if (!Array.isArray(ts)) return chart || null;
  const q = chart.indicators?.quote?.[0] || {};
  const keep = [];
  ts.forEach((t, i) => { if (t <= asOf) keep.push(i); });
  const pick = (arr) => keep.map((i) => (Array.isArray(arr) ? arr[i] : null));
  return {
    meta: chart.meta,
    timestamp: keep.map((i) => ts[i]),
    indicators: { quote: [{ close: pick(q.close), volume: pick(q.volume) }] }
  };
}

// The asOf input of one symbol on one date (ISO). Null when the date is malformed.
//   base:    { symbol, chart, index?, fx?, priceCurrency?, financialCurrency?, ... } (live fields are dropped)
//   records: saved Period_Records of the symbol
function buildInput({ base, records, date }) {
  const asOf = endOfDay(date);
  if (asOf == null) return null;
  const b = base || {};
  return {
    asOf,
    input: {
      ...b,
      summary: null,
      sectorPE: null,
      chart: truncateChart(b.chart, asOf),
      index: b.index ? { ...b.index, chart: truncateChart(b.index.chart, asOf) } : b.index,
      timeseries: timeseriesUpTo(Array.isArray(records) ? records : [], date)
    }
  };
}

// Scores every symbol of a universe on one Decision_Date.
//   inputs:  { SYMBOL: { base, records } }
//   date:    ISO 'YYYY-MM-DD'
//   metricsModule: src/metrics.js (computeMetrics, resolveScore); catalog: data/metrics-catalog.json
//   minCoverage: Score_Coverage share needed to call a score usable (default 0.6)
// Peer values come from the OTHER symbols of the universe on the same date; resolveScore falls back to the
// fixed rule when fewer than 5 peers have a value.
// Returns { SYMBOL: Point_In_Time_Score }:
//   { symbol, date, health, categories: {id: score|null}, sleeves: {value, quality, momentum},
//     events: {move1d, move5d, excess5d, volumeSpike} (number|null, from eventCheck on the truncated input),
//     scores: {metricKey: 1..5}, values: {metricKey: number}, methods: {metricKey: 'peer'|'fixed'|'hybrid'|'info'},
//     coverage: { available, total, ratio }, usable }
function scoreUniverse({ inputs, date, metricsModule, catalog, minCoverage = 0.6 }) {
  const { computeMetrics, resolveScore } = metricsModule;
  const symbols = Object.keys(inputs || {});
  const raw = {};
  const events = {};
  for (const sym of symbols) {
    const built = buildInput({ base: { symbol: sym, ...(inputs[sym]?.base || {}) }, records: inputs[sym]?.records, date });
    raw[sym] = built ? computeMetrics(built.input, { asOf: built.asOf }) : null;
    // Event check on the same truncated input (chart and index chart already cut to the Decision_Date).
    events[sym] = built && typeof metricsModule.eventCheck === 'function' ? metricsModule.eventCheck(built.input) : null;
  }
  const scoreValues = {}; // metricKey -> [{ sym, v }]
  for (const sym of symbols) {
    for (const [key, r] of Object.entries(raw[sym] || {})) {
      if (!r || r.value == null || r.liveOnly) continue;
      const v = r.scoreValue !== undefined ? r.scoreValue : r.value;
      if (finite(v)) (scoreValues[key] = scoreValues[key] || []).push({ sym, v });
    }
  }
  const out = {};
  for (const sym of symbols) {
    const peerValues = {};
    for (const [key, list] of Object.entries(scoreValues)) peerValues[key] = list.filter((p) => p.sym !== sym).map((p) => p.v);
    out[sym] = assemble({ sym, date, results: raw[sym], peerValues, resolveScore, catalog, minCoverage, events: events[sym] });
  }
  return JSON.parse(JSON.stringify(out));
}

// One symbol on its own (no peers: every metric uses the fixed rule).
function scoreSymbol({ symbol, base, records, date, metricsModule, catalog, minCoverage }) {
  const sym = symbol || base?.symbol || 'SYMBOL';
  return scoreUniverse({ inputs: { [sym]: { base, records } }, date, metricsModule, catalog, minCoverage })[sym];
}

const EVENT_KEYS = ['move1d', 'move5d', 'excess5d', 'volumeSpike'];

function assemble({ sym, date, results, peerValues, resolveScore, catalog, minCoverage, events }) {
  const res = results || {};
  const score = { symbol: sym, date, health: null, categories: {}, sleeves: {}, scores: {}, values: {}, methods: {}, events: {}, coverage: null, usable: false };
  for (const k of EVENT_KEYS) score.events[k] = finite(events?.[k]) ? events[k] : null;
  let available = 0, total = 0;
  for (const cat of catalog.categories) {
    const catScores = [];
    for (const def of cat.metrics) {
      const r = res[def.key] || { value: null };
      const { score: s, method } = resolveScore(def, r, peerValues);
      if (method !== 'info') total++;
      if (s != null) { available++; catScores.push(s); }
      if (def.key in score.methods) continue; // key repeated across categories: the first one is the metric's score
      if (method) score.methods[def.key] = method;
      if (r.value != null && finite(r.value)) score.values[def.key] = r.value;
      if (s != null) score.scores[def.key] = s;
    }
    score.categories[cat.id] = catScores.length ? round1(avg(catScores)) : null;
  }
  const catVals = Object.values(score.categories).filter(finite);
  score.health = catVals.length ? round1(avg(catVals)) : null;
  for (const [name, ids] of Object.entries(SLEEVE_CATEGORIES)) {
    const vals = ids.map((id) => score.categories[id]).filter(finite);
    score.sleeves[name] = vals.length ? round1(avg(vals)) : null;
  }
  const ratio = total ? available / total : 0;
  score.coverage = { available, total, ratio };
  score.usable = score.health != null && ratio >= minCoverage;
  return score;
}

module.exports = { scoreUniverse, scoreSymbol, buildInput, truncateChart, SLEEVE_CATEGORIES };
