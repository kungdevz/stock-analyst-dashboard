// Backtest run configuration: defaults, validation and withDefaults.
//
// Pure: no network, no database. Defaults come from the Introduction table of the backtest spec.
// Rule shapes (parsed by lib/backtest/rules.js later):
//   term  { field, op, value }          op in >= > <= < == between ; between takes value [lo, hi]
//   group { all: [rule...] } | { any: [rule...] } | { atLeast: N, of: [rule...] }   (at most 3 levels)
// Rule_Field keys: 'health', 'category:<id>', 'sleeve:value|quality|momentum', 'score:<metricKey>',
// 'value:<metricKey>'.
'use strict';
const catalog = require('../../data/metrics-catalog.json');

const MARKETS = ['US', 'TH'];
const OPS = ['>=', '>', '<=', '<', '==', 'between'];
const SLEEVES = ['value', 'quality', 'momentum'];
const WEIGHTINGS = ['equal', 'score', 'inverse-vol', 'fixed'];
const MODES = ['rebalance-to-target', 'signal-only'];
const PLANS = ['lump', 'dca', 'va'];
const MAX_RULE_DEPTH = 3;
const CATEGORY_IDS = new Set(catalog.categories.map((c) => c.id));
const METRIC_KEYS = new Set(catalog.categories.flatMap((c) => c.metrics.map((m) => m.key)));

const DEFAULTS = Object.freeze({
  market: 'US',
  universe: [],
  from: null,
  to: null,
  strategy: {
    entry: { field: 'health', op: '>=', value: 3.5 },
    exit: { field: 'health', op: '<', value: 3.0 },
    rebalance: { type: 'periodic', unit: 'months', every: 3 },
    rebalanceMode: null, // filled from the trigger: rebalance-to-target (periodic) or signal-only (signal)
    noTradeBand: 0.2,
    maxPositions: 20,
    maxWeight: 0.1,
    executionLag: 1,
    minHoldingDays: 21,
    cooldownDays: 21,
    weighting: { method: 'equal', fixed: {}, volWindow: 63 },
    cash: { target: 0, deploymentCap: 1 },
    staticSleeve: {}
  },
  costs: { commissionBps: 10, slippageBps: 10 },
  split: { outOfSampleShare: 0.3 },
  minScoreCoverage: 0.6,
  contribution: { plan: 'lump', startingCapital: 10000, amount: 1000, every: { unit: 'months', n: 1 }, allowSell: false },
  riskFree: 0,
  walkForward: false,
  seed: 12345,
  horizonDays: 252,
  groups: 5
});

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isInt = (v) => Number.isInteger(v);
const clone = (v) => JSON.parse(JSON.stringify(v));

// Replaced whole, never merged key by key: a rule or trigger is one value.
const ATOMIC = new Set(['fixed', 'staticSleeve', 'entry', 'exit', 'rebalance']);
function merge(base, over) {
  if (!isObj(base) || !isObj(over)) return over === undefined ? clone(base) : clone(over);
  const out = {};
  for (const k of new Set([...Object.keys(base), ...Object.keys(over)])) {
    if (over[k] === undefined) out[k] = clone(base[k]);
    else if (isObj(base[k]) && isObj(over[k]) && !ATOMIC.has(k)) out[k] = merge(base[k], over[k]);
    else out[k] = clone(over[k]);
  }
  return out;
}

function withDefaults(runConfig) {
  const cfg = merge(DEFAULTS, isObj(runConfig) ? runConfig : {});
  if (cfg.strategy.rebalanceMode == null) {
    cfg.strategy.rebalanceMode = cfg.strategy.rebalance?.type === 'signal' ? 'signal-only' : 'rebalance-to-target';
  }
  return cfg;
}

// Market of a symbol: Thai when it ends in .BK, United States when it has no exchange suffix.
function marketOf(symbol) {
  const s = String(symbol || '').trim().toUpperCase();
  if (!s) return null;
  if (/\.BK$/.test(s)) return 'TH';
  if (/\.[A-Z]{1,3}$/.test(s)) return 'OTHER';
  return 'US';
}

const EVENT_FIELDS = ['move1d', 'move5d', 'excess5d', 'volumeSpike'];

function fieldProblem(field) {
  if (typeof field !== 'string' || !field) return 'unknown field (empty)';
  if (field === 'health') return null;
  const [kind, ...rest] = field.split(':');
  const key = rest.join(':');
  if (kind === 'category' && CATEGORY_IDS.has(key)) return null;
  if (kind === 'sleeve' && SLEEVES.includes(key)) return null;
  if ((kind === 'score' || kind === 'value') && METRIC_KEYS.has(key)) return null;
  if (kind === 'event' && EVENT_FIELDS.includes(key)) return null;
  return `unknown field "${field}"`;
}

function isScoreField(field) { return field === 'health' || /^(category|sleeve|score):/.test(field); }

// Returns a list of fault strings for a Signal_Rule (empty when well-formed).
function ruleFaults(rule, label, depth = 0) {
  if (!isObj(rule)) return [`${label}: rule is empty or not an object`];
  const faults = [];
  if ('field' in rule || 'op' in rule) {
    const fp = fieldProblem(rule.field);
    if (fp) faults.push(`${label}: ${fp}`);
    if (!OPS.includes(rule.op)) faults.push(`${label}: bad operator "${rule.op}"`);
    const score = !fp && isScoreField(rule.field);
    const checkNum = (n) => {
      if (!isNum(n)) return faults.push(`${label}: threshold must be a number`);
      if (score && (n < 0 || n > 5)) faults.push(`${label}: score threshold ${n} out of range 0 to 5`);
    };
    if (rule.op === 'between') {
      if (!Array.isArray(rule.value) || rule.value.length !== 2) faults.push(`${label}: between needs [low, high]`);
      else { rule.value.forEach(checkNum); if (isNum(rule.value[0]) && isNum(rule.value[1]) && rule.value[0] > rule.value[1]) faults.push(`${label}: between low is above high`); }
    } else checkNum(rule.value);
    return faults;
  }
  const kinds = ['all', 'any', 'of'].filter((k) => k in rule);
  const list = rule.all || rule.any || rule.of;
  if (!kinds.length) return [`${label}: rule has no term or combinator`];
  if (depth + 1 > MAX_RULE_DEPTH) return [`${label}: rules nest at most ${MAX_RULE_DEPTH} levels`];
  if (!Array.isArray(list) || list.length === 0) return [`${label}: combinator has no terms`];
  if ('of' in rule) {
    if (!isInt(rule.atLeast) || rule.atLeast < 1 || rule.atLeast > list.length) faults.push(`${label}: atLeast must be an integer from 1 to ${list.length}`);
  } else if ('atLeast' in rule) faults.push(`${label}: atLeast needs "of"`);
  list.forEach((r, i) => faults.push(...ruleFaults(r, `${label}[${i}]`, depth + 1)));
  return faults;
}

// Validates a Run_Config (absent settings take defaults). Returns { valid, errors: [{setting, message}], config }.
function validate(runConfig) {
  const cfg = withDefaults(runConfig);
  const errors = [];
  const bad = (setting, message) => errors.push({ setting, message });
  const st = cfg.strategy;

  if (!MARKETS.includes(cfg.market)) bad('market', `market must be one of ${MARKETS.join(', ')}`);
  if (!Array.isArray(cfg.universe) || cfg.universe.length === 0 || cfg.universe.some((s) => typeof s !== 'string' || !s.trim())) bad('universe', 'universe must list at least one symbol');
  else {
    const markets = new Set(cfg.universe.map(marketOf));
    if (markets.size > 1) bad('universe', 'One market per run');
    else {
      const wrong = cfg.universe.find((s) => marketOf(s) !== cfg.market);
      if (wrong) bad('universe', `Symbol ${wrong} is not in the ${cfg.market} market currency; no FX conversion is done`);
    }
  }
  for (const k of ['from', 'to']) if (cfg[k] != null && !/^\d{4}-\d{2}-\d{2}$/.test(String(cfg[k]))) bad(k, `${k} must be YYYY-MM-DD`);
  if (cfg.from && cfg.to && cfg.from > cfg.to) bad('from', 'from is after to');

  errors.push(...ruleFaults(st.entry, 'entry').map((m) => ({ setting: 'entry', message: m })));
  errors.push(...ruleFaults(st.exit, 'exit').map((m) => ({ setting: 'exit', message: m })));

  const r = st.rebalance;
  if (!isObj(r) || !['periodic', 'signal'].includes(r.type)) bad('rebalance', 'rebalance trigger must be periodic or signal-driven');
  else if (r.type === 'periodic') {
    const max = r.unit === 'days' ? 756 : r.unit === 'months' ? 36 : 0;
    if (!max) bad('rebalance', 'periodic trigger unit must be days or months');
    else if (!isInt(r.every) || r.every < 1 || r.every > max) bad('rebalance', `periodic interval must be an integer from 1 to ${max} ${r.unit === 'days' ? 'trading days' : 'months'}`);
  }
  if (!MODES.includes(st.rebalanceMode)) bad('rebalanceMode', `rebalance mode must be one of ${MODES.join(', ')}`);
  if (!isNum(st.noTradeBand) || st.noTradeBand < 0 || st.noTradeBand > 1) bad('noTradeBand', 'no-trade band must be from 0 to 1');
  if (!isInt(st.maxPositions) || st.maxPositions < 1 || st.maxPositions > 100) bad('maxPositions', 'maximum positions must be an integer from 1 to 100');
  if (!isNum(st.maxWeight) || st.maxWeight <= 0 || st.maxWeight > 1) bad('maxWeight', 'maximum position weight must be above 0 and at most 1');
  if (!isInt(st.executionLag) || st.executionLag < 1 || st.executionLag > 5) bad('executionLag', 'execution lag must be an integer from 1 to 5 trading days');
  for (const k of ['minHoldingDays', 'cooldownDays']) if (!isInt(st[k]) || st[k] < 0) bad(k, `${k} must be an integer of 0 or more`);

  const w = st.weighting;
  if (!isObj(w) || !WEIGHTINGS.includes(w.method)) bad('weighting', `weighting method must be one of ${WEIGHTINGS.join(', ')}`);
  else {
    if (!isInt(w.volWindow) || w.volWindow < 2) bad('weighting', 'volatility window must be an integer of 2 or more');
    if (w.method === 'fixed') {
      const entries = Object.entries(w.fixed || {});
      if (!entries.length) bad('weighting', 'fixed weighting needs weights');
      for (const [sym, wt] of entries) {
        if (!cfg.universe.includes(sym)) bad('weighting', `fixed weight names ${sym}, which is not in the universe`);
        if (!isNum(wt) || wt < 0) bad('weighting', `fixed weight of ${sym} must be 0 or more`);
      }
      if (entries.reduce((a, [, x]) => a + (isNum(x) ? x : 0), 0) > 1 + 1e-9) bad('weighting', 'fixed weights sum above 1');
    }
  }
  if (!isNum(st.cash?.target) || st.cash.target < 0 || st.cash.target > 1) bad('cash.target', 'cash target must be from 0 to 1');
  if (!isNum(st.cash?.deploymentCap) || st.cash.deploymentCap <= 0 || st.cash.deploymentCap > 1) bad('cash.deploymentCap', 'deployment cap must be above 0 and at most 1');

  if (!isObj(st.staticSleeve)) bad('staticSleeve', 'static sleeve must map symbols to weights');
  else {
    let sum = 0;
    for (const [sym, wt] of Object.entries(st.staticSleeve)) {
      if (!isNum(wt) || wt < 0) bad('staticSleeve', `static sleeve weight of ${sym} is below 0`);
      else sum += wt;
      if (MARKETS.includes(cfg.market) && marketOf(sym) !== cfg.market) bad('staticSleeve', `Symbol ${sym} is not in the ${cfg.market} market currency; no FX conversion is done`);
    }
    if (sum > 1 + 1e-9) bad('staticSleeve', 'static sleeve weights sum above 1');
  }

  for (const k of ['commissionBps', 'slippageBps']) {
    if (!isNum(cfg.costs?.[k]) || cfg.costs[k] < 0 || cfg.costs[k] > 500) bad(k, `${k} must be from 0 to 500 basis points`);
  }
  const sh = cfg.split?.outOfSampleShare;
  if (!isNum(sh) || sh <= 0 || sh >= 1) bad('split.outOfSampleShare', 'out-of-sample share must be above 0 and below 1');
  if (!isNum(cfg.minScoreCoverage) || cfg.minScoreCoverage <= 0 || cfg.minScoreCoverage > 1) bad('minScoreCoverage', 'minimum score coverage must be above 0 and at most 1');

  const c = cfg.contribution;
  if (!isObj(c) || !PLANS.includes(c.plan)) bad('contribution.plan', `contribution plan must be one of ${PLANS.join(', ')}`);
  else {
    if (!isNum(c.amount) || c.amount < 0) bad('contribution.amount', 'contribution amount is below 0');
    if (!isNum(c.startingCapital) || c.startingCapital < 0) bad('contribution.startingCapital', 'starting capital is below 0');
    const every = c.every;
    if (!isObj(every) || !['days', 'months'].includes(every.unit) || !isInt(every.n) || every.n < 1) bad('contribution.every', 'contribution cadence must be N days or N months, N of 1 or more');
  }
  if (!isNum(cfg.riskFree) || cfg.riskFree < 0) bad('riskFree', 'risk-free rate must be 0 or more');
  if (!isInt(cfg.seed)) bad('seed', 'seed must be an integer');
  if (!isInt(cfg.horizonDays) || cfg.horizonDays < 1) bad('horizonDays', 'horizon must be an integer of 1 or more days');
  if (!isInt(cfg.groups) || cfg.groups < 2) bad('groups', 'group count must be an integer of 2 or more');

  return { valid: errors.length === 0, errors, config: cfg };
}

module.exports = { DEFAULTS, MARKETS, OPS, WEIGHTINGS, MODES, PLANS, MAX_RULE_DEPTH, withDefaults, validate, ruleFaults, marketOf };

