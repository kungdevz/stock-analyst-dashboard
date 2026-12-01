// Position sizing and cash management. Pure.
//
// Weights are fractions of total equity. The rule-driven stock sleeve gets the budget
//   1 - static sleeve total - cash target
// and is sized by the Weighting_Method, each holding capped at the maximum position weight.
// Whatever the caps or empty slots leave over stays in cash (no forced full investment).
'use strict';
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const EPS = 1e-12;

const staticTotal = (staticSleeve) => Object.values(staticSleeve || {}).reduce((a, b) => a + (finite(b) && b > 0 ? b : 0), 0);

// Distributes `budget` over `raw` weights in proportion, capping each at `cap` and redistributing the
// excess to the uncapped ones. Returns { weights, leftover } (leftover > 0 only when every holding is capped).
function capProportional(raw, budget, cap) {
  const keys = Object.keys(raw).filter((k) => raw[k] > 0);
  const out = {};
  let free = keys.slice();
  let remaining = Math.max(0, budget);
  while (free.length && remaining > EPS) {
    const total = free.reduce((a, k) => a + raw[k], 0);
    const capped = free.filter((k) => (raw[k] / total) * remaining >= cap - EPS);
    if (!capped.length) { free.forEach((k) => { out[k] = (raw[k] / total) * remaining; }); remaining = 0; free = []; break; }
    capped.forEach((k) => { out[k] = cap; remaining -= cap; });
    free = free.filter((k) => !capped.includes(k));
  }
  for (const k of keys) if (!(k in out)) out[k] = 0;
  return { weights: out, leftover: Math.max(0, remaining) };
}

// Target weights of the selected holdings.
//   holdings: [{ symbol, score }]  (score = overall health score)
//   opts: { method, fixed, maxWeight, cashTarget, staticSleeve, vols: { SYM: trailing volatility | null } }
// Returns { weights: { SYM: w }, cash, static: total static weight, notes: [string] }.
// Invariant: weights >= 0, sum(weights) + static + cash = 1.
function targetWeights(holdings, opts = {}) {
  const { method = 'equal', fixed = {}, maxWeight = 0.1, cashTarget = 0, staticSleeve = {}, vols = {} } = opts;
  const notes = [];
  const stat = Math.min(1, staticTotal(staticSleeve));
  const budget = Math.max(0, 1 - stat - Math.max(0, cashTarget));
  const list = (holdings || []).filter((h) => h && h.symbol);
  let raw = {};
  let how = method;
  if (method === 'score') {
    // A holding with no score (kept without a usable score) takes the mean score of the others, so it is not dropped.
    const known = list.filter((h) => finite(h.score) && h.score > 0).map((h) => h.score);
    const fill = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 0;
    list.forEach((h) => { raw[h.symbol] = finite(h.score) ? (h.score > 0 ? h.score : 0) : fill; });
  } else if (method === 'inverse-vol') {
    if (list.length && list.every((h) => finite(vols[h.symbol]) && vols[h.symbol] > 0)) list.forEach((h) => { raw[h.symbol] = 1 / vols[h.symbol]; });
    else { how = 'equal'; if (list.length) notes.push('inverse-vol window too short for at least one holding: equal weight used'); }
  } else if (method === 'fixed') {
    list.forEach((h) => { raw[h.symbol] = finite(fixed[h.symbol]) && fixed[h.symbol] > 0 ? fixed[h.symbol] : 0; });
  }
  if (how === 'equal' || (method === 'score' && !Object.values(raw).some((x) => x > 0))) list.forEach((h) => { raw[h.symbol] = 1; });
  let weights;
  if (method === 'fixed') {
    // User weights are absolute; scale down together when they exceed the budget, then cap.
    const sum = Object.values(raw).reduce((a, b) => a + b, 0);
    const k = sum > budget && sum > 0 ? budget / sum : 1;
    weights = {};
    for (const [s, w] of Object.entries(raw)) weights[s] = Math.min(maxWeight, w * k);
  } else {
    weights = capProportional(raw, budget, maxWeight).weights;
  }
  const invested = Object.values(weights).reduce((a, b) => a + b, 0);
  const cash = Math.max(0, 1 - stat - invested);
  return { weights, cash, static: stat, notes };
}

// Trades needed to move from `current` weights to `target` weights.
//   current/target: { SYM: weight }   (static sleeve symbols included in both)
//   opts: { mode: 'rebalance-to-target'|'signal-only', band, cashTarget, deploymentCap, exits: [SYM] }
// Rules:
//  - a held symbol with no target (an exit, or dropped) is sold in full;
//  - a held symbol inside the No_Trade_Band of its target is left alone;
//  - rebalance-to-target trades drifted holdings (above or below) back to target;
//  - signal-only never trims: it sells exits and buys up (new entrants and underweights);
//  - total buying is limited to deploymentCap x (cash after sells - cash target).
// Returns { deltas: { SYM: weight change }, notes }.
function planTrades(current, target, opts = {}) {
  const { mode = 'rebalance-to-target', band = 0.2, cashTarget = 0, deploymentCap = 1 } = opts;
  const cur = current || {}, tgt = target || {};
  const deltas = {};
  const syms = [...new Set([...Object.keys(cur), ...Object.keys(tgt)])].sort();
  let sells = 0, buys = 0;
  for (const s of syms) {
    const c = cur[s] || 0, t = tgt[s] || 0;
    let d = 0;
    if (t <= EPS) d = c > EPS ? -c : 0;
    else if (c <= EPS) d = t;
    else if (Math.abs(c - t) / t > band) d = t - c;
    if (mode === 'signal-only' && d < 0 && t > EPS) d = 0; // signal-only never trims a holding that stays
    if (Math.abs(d) < 1e-9) continue;
    deltas[s] = d;
    if (d < 0) sells -= d; else buys += d;
  }
  const notes = [];
  const cash = 1 - Object.values(cur).reduce((a, b) => a + b, 0);
  const available = Math.max(0, cash + sells - Math.max(0, cashTarget));
  const limit = Math.min(buys, deploymentCap * available);
  if (buys > limit + EPS) {
    const k = buys > 0 ? limit / buys : 0;
    for (const s of Object.keys(deltas)) if (deltas[s] > 0) deltas[s] *= k;
    notes.push(`buying limited to ${limit.toFixed(4)} of equity (deployment cap ${deploymentCap})`);
  }
  for (const s of Object.keys(deltas)) if (Math.abs(deltas[s]) < 1e-9) delete deltas[s];
  return { deltas, notes };
}

// Trailing volatility (sample stdev of daily returns) over the last `window` returns, or null when the
// series has fewer than window + 1 closes up to index `idx`.
function trailingVol(closes, idx, window = 63) {
  if (!Array.isArray(closes) || idx < window) return null;
  const rets = [];
  for (let i = idx - window + 1; i <= idx; i++) {
    const a = closes[i - 1], b = closes[i];
    if (!finite(a) || !finite(b) || a <= 0) return null;
    rets.push(b / a - 1);
  }
  const m = rets.reduce((a, b) => a + b, 0) / rets.length;
  const v = rets.reduce((a, b) => a + (b - m) ** 2, 0) / (rets.length - 1);
  return Math.sqrt(v);
}

module.exports = { staticTotal, capProportional, targetWeights, planTrades, trailingVol };
