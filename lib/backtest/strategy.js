// Strategy: which symbols to buy, sell and keep on a Decision_Date. Pure.
//
// Entry_Rule and Exit_Rule are Signal_Rules (rules.js). Sizing and cash are in sizing.js.
'use strict';
const { evaluate, parse } = require('./rules.js');
const { targetWeights } = require('./sizing.js');

const usable = (s) => s && s.usable !== false && Number.isFinite(s.health);

// Selection on one Decision_Date.
//   scores: { SYM: Point_In_Time_Score }      held: [SYM] currently held rule-driven symbols
//   config: the strategy section of a Run_Config (entry, exit, maxPositions, ...)
//   guard:  optional createSignalGuard() and idx (trading-day index) for signal-driven triggers
// Rules:
//   buy  = usable, not held, Entry true and Exit false, ranked by health desc then symbol, up to the free slots;
//   sell = held and Exit true (Exit wins when both are true);
//   keep = held with neither rule true, or with no usable score (noted).
// Returns { buys, sells, keeps, targets: [{symbol, score}], notes: [{symbol, date, note}], incomplete: [{symbol, fields}] }.
function select({ scores = {}, held = [], config, date = null, guard = null, idx = 0 }) {
  const entry = parse(config.entry), exit = parse(config.exit);
  const heldSet = new Set(held);
  const notes = [], incomplete = [];
  const note = (symbol, text) => notes.push({ symbol, date, note: text });
  const sells = [], keeps = [], candidates = [];
  for (const symbol of Object.keys(scores).sort()) {
    const s = scores[symbol];
    if (!heldSet.has(symbol) && !usable(s)) continue;
    if (heldSet.has(symbol) && !usable(s)) { keeps.push(symbol); note(symbol, 'no score'); continue; }
    const en = evaluate(entry, s), ex = evaluate(exit, s);
    const inc = [...new Set([...en.incomplete, ...ex.incomplete])];
    if (inc.length) incomplete.push({ symbol, fields: inc });
    if (heldSet.has(symbol)) {
      if (ex.result) {
        if (guard && !guard.canSell(symbol, idx)) { keeps.push(symbol); note(symbol, 'sale blocked by the minimum holding period'); }
        else sells.push(symbol);
      } else keeps.push(symbol);
    } else if (en.result && !ex.result) {
      if (guard && !guard.canBuy(symbol, idx)) note(symbol, 'purchase blocked by the cooldown');
      else candidates.push({ symbol, score: s.health });
    }
  }
  for (const h of held) if (!(h in scores)) { keeps.push(h); note(h, 'no score'); }
  candidates.sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0));
  const free = Math.max(0, config.maxPositions - keeps.length);
  const buys = candidates.slice(0, free).map((c) => c.symbol);
  candidates.slice(free).forEach((c) => note(c.symbol, 'no free position slot'));
  const targets = [...keeps, ...buys].map((symbol) => ({ symbol, score: scores[symbol]?.health ?? null }));
  if (guard) { sells.forEach((s) => guard.recordSell(s, idx)); buys.forEach((s) => guard.recordBuy(s, idx)); }
  return { buys, sells, keeps: keeps.sort(), targets, notes, incomplete };
}

// Target weights for a selection (stock sleeve + static sleeve + cash), via sizing.js.
function weightsFor(selection, config, vols = {}) {
  return targetWeights(selection.targets, {
    method: config.weighting.method, fixed: config.weighting.fixed, maxWeight: config.maxWeight,
    cashTarget: config.cash.target, staticSleeve: config.staticSleeve, vols
  });
}

module.exports = { select, weightsFor };
