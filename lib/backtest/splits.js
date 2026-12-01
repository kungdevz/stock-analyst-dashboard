// In-sample / out-of-sample split and walk-forward windows, by time. Pure.
'use strict';
const WALK_FORWARD_GRID = Object.freeze([3.0, 3.5, 4.0]);
const EXIT_OFFSET = 0.5; // the Exit_Rule's matching threshold is the chosen Entry threshold minus this

// Splits sorted Decision_Dates: the last `share` of them are out of sample.
// Returns { inSample: [...], outOfSample: [...] }; every out-of-sample date is after every in-sample date.
function splitDecisionDates(dates, share = 0.3) {
  const d = [...(dates || [])].sort();
  const oos = Math.min(Math.max(d.length - 1, 0), Math.max(d.length > 1 ? 1 : 0, Math.round(d.length * share)));
  return { inSample: d.slice(0, d.length - oos), outOfSample: d.slice(d.length - oos) };
}

// Inclusive date ranges for slicing curves: the whole run, the in-sample part (up to the day before the first
// out-of-sample Decision_Date on `calendar`) and the out-of-sample part (from that Decision_Date).
function segmentRanges(calendar, decisionDates, share = 0.3) {
  const cal = calendar || [];
  const { inSample, outOfSample } = splitDecisionDates(decisionDates, share);
  const all = { from: cal[0] ?? null, to: cal[cal.length - 1] ?? null };
  if (!inSample.length || !outOfSample.length) return { all, inSample: null, outOfSample: null, reason: 'fewer than 2 Decision_Dates to split' };
  const cut = outOfSample[0];
  const before = cal.filter((d) => d < cut);
  return {
    all,
    inSample: { from: all.from, to: before[before.length - 1] ?? null, decisionDates: inSample },
    outOfSample: { from: cut, to: all.to, decisionDates: outOfSample }
  };
}

// Non-overlapping walk-forward windows over Decision_Dates: each test window follows its training window,
// and the training window holds only dates before the test window's first date.
// Refuses (with the number of dates missing) when there are fewer dates than one training plus one test window.
function walkForwardWindows(dates, { train, test } = {}) {
  const d = [...(dates || [])].sort();
  const trainSize = train ?? Math.max(1, Math.floor(d.length / 2));
  const testSize = test ?? Math.max(1, Math.floor(d.length / 4));
  if (d.length < trainSize + testSize) return { refused: true, reason: `walk-forward needs ${trainSize + testSize} Decision_Dates (training ${trainSize} + test ${testSize}), ${d.length} available`, missing: trainSize + testSize - d.length, windows: [] };
  const windows = [];
  for (let start = trainSize; start + testSize <= d.length; start += testSize) windows.push({ train: d.slice(start - trainSize, start), test: d.slice(start, start + testSize) });
  return { refused: false, windows };
}

// The Primary_Threshold of an Entry_Rule: the first term over a score field (operator >= or >) with a number.
// Returns the path (array of keys) or null when the rule has nothing to tune.
function primaryThresholdPath(rule, path = []) {
  if (!rule || typeof rule !== 'object') return null;
  if ('field' in rule) {
    const scoreField = rule.field === 'health' || /^(category|sleeve|score):/.test(rule.field);
    return scoreField && (rule.op === '>=' || rule.op === '>') && typeof rule.value === 'number' ? [...path, 'value'] : null;
  }
  const key = rule.all ? 'all' : rule.any ? 'any' : 'of';
  for (let i = 0; i < (rule[key] || []).length; i++) {
    const p = primaryThresholdPath(rule[key][i], [...path, key, i]);
    if (p) return p;
  }
  return null;
}
const getAt = (o, p) => p.reduce((a, k) => a[k], o);
function setAt(rule, p, v) {
  const copy = JSON.parse(JSON.stringify(rule));
  getAt(copy, p.slice(0, -1))[p[p.length - 1]] = v;
  return copy;
}
// Entry/Exit rules for one grid value, or null when the Entry_Rule has no numeric Primary_Threshold to tune.
// The Exit_Rule's matching threshold (its first numeric score term) becomes value - 0.5; the rest is unchanged.
function withThreshold(entry, exit, value) {
  const ep = primaryThresholdPath(entry);
  if (!ep) return null;
  const exitPath = (function find(rule, path = []) {
    if ('field' in rule) return typeof rule.value === 'number' && /^(health|category:|sleeve:|score:)/.test(rule.field) ? [...path, 'value'] : null;
    const key = rule.all ? 'all' : rule.any ? 'any' : 'of';
    for (let i = 0; i < (rule[key] || []).length; i++) { const p = find(rule[key][i], [...path, key, i]); if (p) return p; }
    return null;
  })(exit);
  return { entry: setAt(entry, ep, value), exit: exitPath ? setAt(exit, exitPath, Math.max(0, value - EXIT_OFFSET)) : exit };
}

module.exports = { WALK_FORWARD_GRID, EXIT_OFFSET, splitDecisionDates, segmentRanges, walkForwardWindows, primaryThresholdPath, withThreshold };
