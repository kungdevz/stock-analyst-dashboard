// Backtest form checks in the browser (Requirement 29). Pure ES module: no DOM, no network.
// Mirrors lib/backtest/config.js validate() rule for rule, in plain words, and names the form field to mark.
// The server stays the final authority; test/backtest-form-check.mjs keeps the two in step (same valid/invalid
// answer on a table of edge cases, same DEFAULTS).
// An empty number box is absent from the Run_Config, so it takes the default, exactly as on the server.

export const DEFAULTS = Object.freeze({
  market: 'US',
  universe: [],
  from: null,
  to: null,
  strategy: {
    entry: { field: 'health', op: '>=', value: 3.5 },
    exit: { field: 'health', op: '<', value: 3.0 },
    rebalance: { type: 'periodic', unit: 'months', every: 3 },
    rebalanceMode: null,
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

// Server setting name -> form element id (errors from a 400 are shown next to this element).
export const SETTING_FIELD = Object.freeze({
  market: 'f-market', universe: 'f-universe', from: 'f-from', to: 'f-to',
  entry: 'rule-entry', exit: 'rule-exit', rebalance: 'f-every', rebalanceMode: 'f-mode',
  noTradeBand: 'f-band', maxPositions: 'f-maxpos', maxWeight: 'f-maxw', executionLag: 'f-lag',
  minHoldingDays: 'f-minhold', cooldownDays: 'f-cooldown', weighting: 'f-weighting',
  'cash.target': 'f-cash', 'cash.deploymentCap': 'f-cap', staticSleeve: 'sleeve-rows',
  commissionBps: 'f-comm', slippageBps: 'f-slip', 'split.outOfSampleShare': 'f-oos', minScoreCoverage: 'f-cov',
  'contribution.plan': 'f-plan', 'contribution.amount': 'f-amount', 'contribution.startingCapital': 'f-capital',
  'contribution.every': 'f-cn', riskFree: 'f-rf', seed: 'f-seed', horizonDays: 'f-horizon', groups: 'f-groups'
});

const MARKETS = ['US', 'TH'];
const MARKET_NAME = { US: 'a US stock (no exchange suffix)', TH: 'a Thai stock (ending in .BK)' };
const OPS = ['>=', '>', '<=', '<', '==', 'between'];
const SLEEVES = ['value', 'quality', 'momentum'];
const WEIGHTINGS = ['equal', 'score', 'inverse-vol', 'fixed'];
const MODES = ['rebalance-to-target', 'signal-only'];
const PLANS = ['lump', 'dca', 'va'];
const MAX_RULE_DEPTH = 3;
const EPS = 1e-9;

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isInt = (v) => Number.isInteger(v);
const clone = (v) => JSON.parse(JSON.stringify(v));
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
export function withDefaults(runConfig) {
  const cfg = merge(DEFAULTS, isObj(runConfig) ? runConfig : {});
  if (cfg.strategy.rebalanceMode == null) cfg.strategy.rebalanceMode = cfg.strategy.rebalance?.type === 'signal' ? 'signal-only' : 'rebalance-to-target';
  return cfg;
}

export function marketOf(symbol) {
  const s = String(symbol || '').trim().toUpperCase();
  if (!s) return null;
  if (/\.BK$/.test(s)) return 'TH';
  if (/\.[A-Z]{1,3}$/.test(s)) return 'OTHER';
  return 'US';
}
const fmt = (n) => (isNum(n) ? String(Math.round(n * 1000) / 1000) : String(n));

const EVENT_FIELDS = ['move1d', 'move5d', 'excess5d', 'volumeSpike'];

// known: optional { categoryIds: Set, metricKeys: Set }; without it any category/score/value key is accepted.
function fieldKnown(field, known) {
  if (typeof field !== 'string' || !field) return false;
  if (field === 'health') return true;
  const [kind, ...rest] = field.split(':');
  const key = rest.join(':');
  if (kind === 'sleeve') return SLEEVES.includes(key);
  if (kind === 'category') return known ? known.categoryIds.has(key) : !!key;
  if (kind === 'score' || kind === 'value') return known ? known.metricKeys.has(key) : !!key;
  if (kind === 'event') return EVENT_FIELDS.includes(key);
  return false;
}
const isScoreField = (f) => f === 'health' || /^(category|sleeve|score):/.test(f);

// Problems of one Signal_Rule. path: child indexes from the rule's top group ([] = the rule itself).
export function ruleProblems(rule, known, path = [], depth = 0) {
  const out = [];
  const where = path.length ? `condition ${path.map((i) => i + 1).join('.')}` : 'the condition';
  const add = (message) => out.push({ path, message });
  if (!isObj(rule)) { add('Add at least one condition.'); return out; }
  if ('field' in rule || 'op' in rule) {
    const knownField = fieldKnown(rule.field, known);
    if (!knownField) add(`In ${where}, choose a score or metric from the list.`);
    if (!OPS.includes(rule.op)) add(`In ${where}, choose a comparison (>=, >, <=, <, == or between).`);
    const score = knownField && isScoreField(rule.field);
    const checkNum = (n, label) => {
      if (!isNum(n)) return add(`In ${where}, enter a number${label}.`);
      if (score && (n < 0 || n > 5)) add(`In ${where}, scores run from 0 to 5; ${fmt(n)} is outside that range.`);
    };
    if (rule.op === 'between') {
      if (!Array.isArray(rule.value) || rule.value.length !== 2) add(`In ${where}, "between" needs a low and a high number.`);
      else {
        checkNum(rule.value[0], ' for the low end');
        checkNum(rule.value[1], ' for the high end');
        if (isNum(rule.value[0]) && isNum(rule.value[1]) && rule.value[0] > rule.value[1]) add(`In ${where}, the low end (${fmt(rule.value[0])}) is above the high end (${fmt(rule.value[1])}).`);
      }
    } else checkNum(rule.value, '');
    return out;
  }
  const list = rule.all || rule.any || rule.of;
  if (!['all', 'any', 'of'].some((k) => k in rule)) { add(`${where[0].toUpperCase()}${where.slice(1)} is empty.`); return out; }
  if (depth + 1 > MAX_RULE_DEPTH) { add(`Groups can be nested at most ${MAX_RULE_DEPTH} levels deep.`); return out; }
  if (!Array.isArray(list) || list.length === 0) { add(path.length ? `The group at ${where} has no conditions; add one or remove the group.` : 'Add at least one condition.'); return out; }
  if ('of' in rule) {
    if (!isInt(rule.atLeast) || rule.atLeast < 1 || rule.atLeast > list.length) add(`"At least N of" needs a whole number N from 1 to ${list.length}${path.length ? ` (group at ${where})` : ''}.`);
  } else if ('atLeast' in rule) add('"At least N" is set on a group that is not "At least N of".');
  list.forEach((r, i) => out.push(...ruleProblems(r, known, [...path, i], depth + 1)));
  return out;
}

// Checks the Run_Config the page builds. Returns [{ field, message, path? }]; empty when the form is fine.
// A missing Universe is allowed here (the server then uses every saved stock of the market).
export function checkForm(runConfig, known) {
  const cfg = withDefaults(runConfig);
  const out = [];
  const bad = (field, message) => out.push({ field, message });
  const st = cfg.strategy;
  const range = (v, lo, hi) => isNum(v) && v >= lo && v <= hi;

  if (!MARKETS.includes(cfg.market)) bad('f-market', 'Choose the US or the Thai market.');
  const uni = runConfig?.universe;
  if (uni !== undefined) {
    if (!Array.isArray(uni) || uni.length === 0 || uni.some((s) => typeof s !== 'string' || !s.trim())) bad('f-universe', 'Type at least one stock symbol, or leave the box empty to use every stock with saved statements.');
    else if (MARKETS.includes(cfg.market)) {
      const wrong = uni.filter((s) => marketOf(s) !== cfg.market);
      if (wrong.length) bad('f-universe', `${wrong.slice(0, 3).join(', ')}${wrong.length > 3 ? '…' : ''} ${wrong.length > 1 ? 'are' : 'is'} not ${MARKET_NAME[cfg.market]}. One run tests one market, because prices are not converted between currencies.`);
    } else if (new Set(uni.map(marketOf)).size > 1) bad('f-universe', 'Use stocks from one market only.');
  }
  for (const [k, id] of [['from', 'f-from'], ['to', 'f-to']]) if (cfg[k] != null && !/^\d{4}-\d{2}-\d{2}$/.test(String(cfg[k]))) bad(id, 'Enter a full date.');
  if (cfg.from && cfg.to && cfg.from > cfg.to) bad('f-to', 'The end date must be after the start date.');

  for (const [rule, id, name] of [[st.entry, 'rule-entry', 'Buy'], [st.exit, 'rule-exit', 'Sell']]) {
    for (const p of ruleProblems(rule, known)) out.push({ field: id, path: p.path, message: `${name} rule: ${p.message}` });
  }

  const r = st.rebalance;
  if (!isObj(r) || !['periodic', 'signal'].includes(r.type)) bad('f-trigger', 'Choose when to rebalance.');
  else if (r.type === 'periodic') {
    const max = r.unit === 'days' ? 756 : r.unit === 'months' ? 36 : 0;
    if (!max) bad('f-unit', 'Choose months or trading days.');
    else if (!isInt(r.every) || r.every < 1 || r.every > max) bad('f-every', `Rebalance every 1 to ${max} ${r.unit === 'days' ? 'trading days' : 'months'}, as a whole number.`);
  }
  if (!MODES.includes(st.rebalanceMode)) bad('f-mode', 'Choose a rebalance mode.');
  if (!range(st.noTradeBand, 0, 1)) bad('f-band', 'Enter a number from 0 to 1 (0.2 means 20%).');
  if (!isInt(st.maxPositions) || st.maxPositions < 1 || st.maxPositions > 100) bad('f-maxpos', 'Enter a whole number from 1 to 100.');
  if (!isNum(st.maxWeight) || st.maxWeight <= 0 || st.maxWeight > 1) bad('f-maxw', 'Enter a number above 0 and at most 1 (0.1 means 10% of the portfolio).');
  if (!isInt(st.executionLag) || st.executionLag < 1 || st.executionLag > 5) bad('f-lag', 'Enter a whole number of trading days from 1 to 5.');
  if (!isInt(st.minHoldingDays) || st.minHoldingDays < 0) bad('f-minhold', 'Enter a whole number of days, 0 or more.');
  if (!isInt(st.cooldownDays) || st.cooldownDays < 0) bad('f-cooldown', 'Enter a whole number of days, 0 or more.');

  const w = st.weighting;
  if (!isObj(w) || !WEIGHTINGS.includes(w.method)) bad('f-weighting', 'Choose a weighting method.');
  else {
    if (!isInt(w.volWindow) || w.volWindow < 2) bad('f-volwin', 'Enter a whole number of days, 2 or more.');
    if (w.method === 'fixed') {
      const entries = Object.entries(w.fixed || {});
      const uniList = Array.isArray(cfg.universe) ? cfg.universe : [];
      if (!entries.length) bad('f-fixed', 'Enter a weight for each stock, like AAPL=0.2, MSFT=0.1.');
      const outside = entries.filter(([sym]) => !uniList.includes(sym)).map(([s]) => s);
      if (outside.length) bad('f-fixed', uniList.length ? `${outside.join(', ')} ${outside.length > 1 ? 'are' : 'is'} not in your stock list. Fixed weights can only name stocks you are testing.` : 'Fixed weights need the stock list: type the stocks to test in the Stocks box.');
      const badW = entries.filter(([, x]) => !isNum(x) || x < 0).map(([s]) => s);
      if (badW.length) bad('f-fixed', `Give ${badW.join(', ')} a weight of 0 or more.`);
      const sum = entries.reduce((a, [, x]) => a + (isNum(x) ? x : 0), 0);
      if (sum > 1 + EPS) bad('f-fixed', `The fixed weights add up to ${fmt(sum)}; the total must be 1 or less.`);
    }
  }
  if (!range(st.cash?.target, 0, 1)) bad('f-cash', 'Enter a number from 0 to 1 (0.1 keeps 10% in cash).');
  if (!isNum(st.cash?.deploymentCap) || st.cash.deploymentCap <= 0 || st.cash.deploymentCap > 1) bad('f-cap', 'Enter a number above 0 and at most 1 (1 means all money can be invested).');

  if (!isObj(st.staticSleeve)) bad('sleeve-rows', 'Each fixed asset needs a symbol and a weight.');
  else {
    let sum = 0;
    for (const [sym, wt] of Object.entries(st.staticSleeve)) {
      if (!isNum(wt) || wt < 0) bad('sleeve-rows', `Give ${sym} a weight of 0 or more.`);
      else sum += wt;
      if (MARKETS.includes(cfg.market) && marketOf(sym) !== cfg.market) bad('sleeve-rows', `${sym} is not ${MARKET_NAME[cfg.market]}; fixed assets must be in the same market.`);
    }
    if (sum > 1 + EPS) bad('sleeve-rows', `The fixed-asset weights add up to ${fmt(sum)}; the total must be 1 or less.`);
  }

  if (!range(cfg.costs?.commissionBps, 0, 500)) bad('f-comm', 'Enter 0 to 500 basis points (10 = 0.10% per trade).');
  if (!range(cfg.costs?.slippageBps, 0, 500)) bad('f-slip', 'Enter 0 to 500 basis points (10 = 0.10% per trade).');
  const sh = cfg.split?.outOfSampleShare;
  if (!isNum(sh) || sh <= 0 || sh >= 1) bad('f-oos', 'Enter a number above 0 and below 1 (0.3 holds back the last 30%).');
  if (!isNum(cfg.minScoreCoverage) || cfg.minScoreCoverage <= 0 || cfg.minScoreCoverage > 1) bad('f-cov', 'Enter a number above 0 and at most 1 (0.6 means 60% of the metrics).');

  const c = cfg.contribution;
  if (!isObj(c) || !PLANS.includes(c.plan)) bad('f-plan', 'Choose how money goes in.');
  else {
    if (!isNum(c.startingCapital) || c.startingCapital < 0) bad('f-capital', 'Enter an amount of 0 or more.');
    if (!isNum(c.amount) || c.amount < 0) bad('f-amount', 'Enter an amount of 0 or more.');
    const e = c.every;
    if (!isObj(e) || !['days', 'months'].includes(e.unit)) bad('f-cunit', 'Choose days or months.');
    else if (!isInt(e.n) || e.n < 1) bad('f-cn', 'Enter a whole number, 1 or more.');
  }
  if (!isNum(cfg.riskFree) || cfg.riskFree < 0) bad('f-rf', 'Enter a yearly rate of 0 or more (0.02 means 2%).');
  if (!isInt(cfg.seed)) bad('f-seed', 'Enter a whole number.');
  if (!isInt(cfg.horizonDays) || cfg.horizonDays < 1) bad('f-horizon', 'Enter a whole number of days, 1 or more.');
  if (!isInt(cfg.groups) || cfg.groups < 2) bad('f-groups', 'Enter a whole number, 2 or more.');
  return out;
}
