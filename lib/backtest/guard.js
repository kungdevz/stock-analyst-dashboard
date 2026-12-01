// Data_Guard: decides the Verdict of a Run. All thresholds live in GUARD so a test can read them.
//
// metrics: { usableDecisionDates, medianUsableSymbols, symbolsWithScore, completedTrades, spanYears,
//            oosDecisionDates, universeSize }
// Every condition is "value below limit", so more dates, trades or symbols never worsen the Verdict.
// A short Trade count never refuses; it only lowers confidence (Requirement 11.1, 11.3).
'use strict';
const GUARD = Object.freeze({
  refuse: Object.freeze({ usableDecisionDates: 4, medianUsableSymbols: 5 }),
  lowConfidence: Object.freeze({ usableDecisionDates: 12, completedTrades: 30, symbolsWithScore: 20, spanYears: 3, oosDecisionDates: 4 }),
  groupCount: 5
});

const num = (v) => (Number.isFinite(v) ? v : 0);

// Plain-English text for each condition. `name`, `value` and `limit` stay on every reason for tests
// and tools; `message` is what the CLI and the page show. "Rebalance date" is the user-facing word for
// a Decision_Date.
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const yrs = (v) => (Math.round(v * 10) / 10).toString();
const MESSAGES = Object.freeze({
  refused: {
    usableDecisionDates: (v, l) => `Only ${plural(v, 'rebalance date', 'rebalance dates')} could be scored; at least ${l} are needed for a result.`,
    medianUsableSymbols: (v, l) => `On a typical rebalance date only ${plural(v, 'stock', 'stocks')} had a score; at least ${l} are needed to compare stocks.`
  },
  'low-confidence': {
    usableDecisionDates: (v, l) => `Only ${plural(v, 'rebalance date was', 'rebalance dates were')} scored; ${l} or more give a more reliable result.`,
    completedTrades: (v, l) => `Only ${plural(v, 'trade was', 'trades were')} completed (bought and later sold); ${l} or more are needed to judge the strategy.`,
    symbolsWithScore: (v, l) => `Only ${plural(v, 'stock', 'stocks')} had a score; ${l} or more make the comparison reliable.`,
    spanYears: (v, l) => `The test covers ${yrs(v)} years; ${l} or more years are needed to see a full market cycle.`,
    oosDecisionDates: (v, l) => `The held-back test period (out-of-sample) has only ${plural(v, 'rebalance date', 'rebalance dates')}; at least ${l} are needed.`
  }
});
function describe(level, r) {
  const f = MESSAGES[level]?.[r.name];
  return { ...r, message: f ? f(r.value, r.limit) : `${r.name}: ${r.value} (limit ${r.limit})` };
}

function verdict(metrics, guard = GUARD) {
  const m = metrics || {};
  // Small-universe exemption (11.10): the symbol-count conditions do not apply below the group count.
  const exempt = num(m.universeSize) < guard.groupCount;
  const refusals = [];
  const lows = [];
  const check = (list, name, limit, skip) => { if (!skip && num(m[name]) < limit) list.push({ name, value: num(m[name]), limit }); };
  check(refusals, 'usableDecisionDates', guard.refuse.usableDecisionDates);
  check(refusals, 'medianUsableSymbols', guard.refuse.medianUsableSymbols, exempt);
  if (refusals.length) return { level: 'refused', reasons: refusals.map((r) => describe('refused', r)) };
  check(lows, 'usableDecisionDates', guard.lowConfidence.usableDecisionDates);
  check(lows, 'completedTrades', guard.lowConfidence.completedTrades);
  check(lows, 'symbolsWithScore', guard.lowConfidence.symbolsWithScore, exempt);
  check(lows, 'spanYears', guard.lowConfidence.spanYears);
  check(lows, 'oosDecisionDates', guard.lowConfidence.oosDecisionDates);
  return lows.length ? { level: 'low-confidence', reasons: lows.map((r) => describe('low-confidence', r)) } : { level: 'ok', reasons: [] };
}

module.exports = { GUARD, verdict, describe };
