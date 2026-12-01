// Backtest config, guard and constants checks (offline, no network, no database).
import { createRequire } from 'node:module';
import fc from 'fast-check';
const require = createRequire(import.meta.url);
const { validate, withDefaults, DEFAULTS } = require('../lib/backtest/config.js');
const { GUARD, verdict } = require('../lib/backtest/guard.js');
const { Disclaimer_Text } = require('../lib/backtest/disclaimer.js');
const { Non_Point_In_Time_List } = require('../lib/backtest/limitations.js');
const { createRng } = require('../lib/backtest/rng.js');
let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };
const U = ['AAPL', 'MSFT', 'GOOG', 'AMZN', 'META'];
const check = (over) => validate({ universe: U, ...over });
const bad = (over, setting, msg) => {
  const r = check(over);
  ok(!r.valid && r.errors.some((e) => e.setting === setting), `${msg} is refused naming ${setting}`);
};

// Defaults and valid configs
ok(check({}).valid, 'defaults with a universe are valid');
const d = withDefaults({ universe: U });
ok(d.strategy.maxPositions === 20 && d.strategy.maxWeight === 0.1 && d.strategy.executionLag === 1, 'position and lag defaults');
ok(d.costs.commissionBps === 10 && d.costs.slippageBps === 10 && d.split.outOfSampleShare === 0.3, 'cost and split defaults');
ok(d.minScoreCoverage === 0.6 && d.riskFree === 0 && d.contribution.plan === 'lump', 'coverage, risk-free and plan defaults');
ok(d.strategy.rebalance.unit === 'months' && d.strategy.rebalance.every === 3 && d.strategy.rebalanceMode === 'rebalance-to-target', 'rebalance default');
ok(withDefaults({ strategy: { rebalance: { type: 'signal' } } }).strategy.rebalanceMode === 'signal-only', 'signal trigger defaults to signal-only');
ok(d.strategy.noTradeBand === 0.2 && d.strategy.cash.target === 0 && d.strategy.cash.deploymentCap === 1 && d.strategy.weighting.method === 'equal', 'sizing defaults');
ok(d.strategy.entry.value >= d.strategy.exit.value && d.strategy.entry.value === 3.5 && d.strategy.exit.value === 3.0, 'default entry 3.5 is at or above exit 3.0');
ok(JSON.stringify(DEFAULTS.universe) === '[]' && withDefaults({}).universe !== DEFAULTS.universe, 'defaults are not shared');

// Market and currency
bad({ universe: ['AAPL', 'PTT.BK'] }, 'universe', 'mixed markets');
ok(check({ universe: ['AAPL', 'PTT.BK'] }).errors[0].message === 'One market per run', 'mixed markets reason is "One market per run"');
ok(check({ market: 'TH', universe: ['PTT.BK', 'KBANK.BK'] }).valid, 'Thai universe is valid');
ok(/PTT\.BK/.test(check({ market: 'US', universe: ['PTT.BK'] }).errors[0]?.message || ''), 'wrong-market symbol is named');
bad({ strategy: { staticSleeve: { 'BND.BK': 0.1 } } }, 'staticSleeve', 'static sleeve symbol in another currency');
ok(check({ strategy: { staticSleeve: { BND: 0.2 } } }).valid, 'same-market static sleeve is valid');
bad({ universe: [] }, 'universe', 'empty universe');

// Ranges
bad({ strategy: { maxPositions: 0 } }, 'maxPositions', 'maxPositions 0');
bad({ strategy: { maxPositions: 101 } }, 'maxPositions', 'maxPositions 101');
ok(check({ strategy: { maxPositions: 1 } }).valid && check({ strategy: { maxPositions: 100 } }).valid, 'maxPositions bounds 1 and 100 are valid');
bad({ strategy: { maxWeight: 0 } }, 'maxWeight', 'maxWeight 0');
bad({ strategy: { maxWeight: 1.1 } }, 'maxWeight', 'maxWeight 1.1');
ok(check({ strategy: { maxWeight: 1 } }).valid, 'maxWeight 1 is valid');
bad({ strategy: { executionLag: 0 } }, 'executionLag', 'lag 0');
bad({ strategy: { executionLag: 6 } }, 'executionLag', 'lag 6');
bad({ costs: { commissionBps: -1 } }, 'commissionBps', 'negative commission');
bad({ costs: { slippageBps: 501 } }, 'slippageBps', 'slippage 501');
ok(check({ costs: { commissionBps: 0, slippageBps: 500 } }).valid, 'cost bounds 0 and 500 are valid');
bad({ strategy: { cash: { target: 1.1 } } }, 'cash.target', 'cash target 1.1');
bad({ strategy: { cash: { target: -0.1 } } }, 'cash.target', 'cash target -0.1');
bad({ strategy: { cash: { deploymentCap: 0 } } }, 'cash.deploymentCap', 'deployment cap 0');
bad({ strategy: { cash: { deploymentCap: 1.5 } } }, 'cash.deploymentCap', 'deployment cap 1.5');
bad({ strategy: { noTradeBand: 1.2 } }, 'noTradeBand', 'band 1.2');
bad({ strategy: { rebalanceMode: 'weekly' } }, 'rebalanceMode', 'unknown rebalance mode');
bad({ riskFree: -0.01 }, 'riskFree', 'negative risk-free');
bad({ split: { outOfSampleShare: 0 } }, 'split.outOfSampleShare', 'oos share 0');

// Rules
bad({ strategy: { entry: { field: 'health', op: '>=', value: 5.5 } } }, 'entry', 'entry threshold 5.5');
bad({ strategy: { exit: { field: 'health', op: '<', value: -1 } } }, 'exit', 'exit threshold -1');
bad({ strategy: { entry: { field: 'nope', op: '>=', value: 3 } } }, 'entry', 'unknown field');
bad({ strategy: { entry: { field: 'health', op: '=>', value: 3 } } }, 'entry', 'bad operator');
bad({ strategy: { entry: {} } }, 'entry', 'empty rule');
bad({ strategy: { entry: { all: [] } } }, 'entry', 'empty combinator');
ok(check({ strategy: { entry: { field: 'category:price-momentum', op: '>=', value: 4 } } }).valid, 'category rule is valid');
ok(check({ strategy: { entry: { atLeast: 2, of: [{ field: 'score:grossMargin', op: '>=', value: 4 }, { field: 'sleeve:quality', op: '>=', value: 4 }, { field: 'value:grossMargin', op: 'between', value: [10, 60] }] } } }).valid, 'at-least-N-of rule is valid');
bad({ strategy: { entry: { atLeast: 4, of: [{ field: 'health', op: '>=', value: 3 }] } } }, 'entry', 'atLeast above term count');
const deep = { all: [{ all: [{ all: [{ all: [{ field: 'health', op: '>=', value: 3 }] }] }] }] };
bad({ strategy: { entry: deep } }, 'entry', 'rule nested 4 levels');
ok(check({ strategy: { entry: { all: [{ all: [{ any: [{ field: 'health', op: '>=', value: 3 }] }] }] } } }).valid, 'rule nested 3 levels is valid');

// Rebalance trigger
bad({ strategy: { rebalance: { type: 'daily' } } }, 'rebalance', 'unknown trigger');
bad({ strategy: { rebalance: { type: 'periodic', unit: 'days', every: 757 } } }, 'rebalance', '757 days');
bad({ strategy: { rebalance: { type: 'periodic', unit: 'months', every: 37 } } }, 'rebalance', '37 months');
bad({ strategy: { rebalance: { type: 'periodic', unit: 'months', every: 0 } } }, 'rebalance', '0 months');
ok(check({ strategy: { rebalance: { type: 'periodic', unit: 'days', every: 756 } } }).valid && check({ strategy: { rebalance: { type: 'signal' } } }).valid, 'trigger bounds and signal are valid');

// Static sleeve, weighting, contribution
bad({ strategy: { staticSleeve: { BND: -0.1 } } }, 'staticSleeve', 'negative sleeve weight');
bad({ strategy: { staticSleeve: { BND: 0.6, AGG: 0.6 } } }, 'staticSleeve', 'sleeve weights above 1');
bad({ strategy: { weighting: { method: 'magic' } } }, 'weighting', 'unknown weighting');
bad({ strategy: { weighting: { method: 'fixed', fixed: { ZZZ: 0.1 } } } }, 'weighting', 'fixed weight for absent symbol');
bad({ strategy: { weighting: { method: 'fixed', fixed: { AAPL: 0.7, MSFT: 0.7 } } } }, 'weighting', 'fixed weights above 1');
ok(check({ strategy: { weighting: { method: 'fixed', fixed: { AAPL: 0.5, MSFT: 0.5 } } } }).valid, 'fixed weights summing to 1 are valid');
bad({ contribution: { plan: 'weekly' } }, 'contribution.plan', 'unknown plan');
bad({ contribution: { plan: 'dca', amount: -5 } }, 'contribution.amount', 'negative amount');
ok(check({ contribution: { plan: 'va', amount: 500 } }).valid, 'value averaging is valid');

// Guard: thresholds and verdict
const base = { usableDecisionDates: 40, medianUsableSymbols: 25, symbolsWithScore: 25, completedTrades: 60, spanYears: 4, oosDecisionDates: 10, universeSize: 30 };
ok(verdict(base).level === 'ok' && verdict(base).reasons.length === 0, 'full data is ok');
ok(verdict({ ...base, usableDecisionDates: 3 }).level === 'refused', 'fewer than 4 usable Decision_Dates is refused');
ok(verdict({ ...base, medianUsableSymbols: 4 }).level === 'refused', 'fewer than 5 symbols with a score is refused');
for (const trades of [0, 3, 9, 29]) {
  const v = verdict({ ...base, completedTrades: trades });
  ok(v.level === 'low-confidence' && v.reasons.some((r) => r.name === 'completedTrades' && r.value === trades && r.limit === 30), `${trades} completed Trades is low-confidence, not refused`);
}
ok(verdict({ ...base, completedTrades: 0, usableDecisionDates: 12, symbolsWithScore: 5, medianUsableSymbols: 5, universeSize: 5 }).level === 'low-confidence', 'single-stock-like few trades is low-confidence');
ok(verdict({ ...base, spanYears: 2 }).level === 'low-confidence', 'span under 3 years is low-confidence');
// Every condition has a plain-English message that states the value and the limit
{
  const refusedV = verdict({ ...base, usableDecisionDates: 0, medianUsableSymbols: 1 });
  const lowV = verdict({ ...base, usableDecisionDates: 5, completedTrades: 2, symbolsWithScore: 6, spanYears: 1.24, oosDecisionDates: 1 });
  for (const x of [...refusedV.reasons, ...lowV.reasons]) {
    ok(typeof x.message === 'string' && x.message.includes(String(x.limit)) && !/[a-z][A-Z]/.test(x.message.replace(/out-of-sample/g, '')), `${x.name} has a readable message: ${x.message}`);
  }
  ok(refusedV.reasons[0].message === 'Only 0 rebalance dates could be scored; at least 4 are needed for a result.', 'the 0-dates message reads plainly');
}
ok(verdict({ ...base, oosDecisionDates: 3 }).level === 'low-confidence', 'under 4 out-of-sample dates is low-confidence');
const exempt = verdict({ ...base, universeSize: 1, medianUsableSymbols: 1, symbolsWithScore: 1 });
ok(exempt.level === 'ok', 'a universe below the group count is exempt from the symbol-count conditions');
ok(verdict({ ...base, universeSize: 1, medianUsableSymbols: 1, symbolsWithScore: 1, usableDecisionDates: 3 }).level === 'refused', 'the exempt universe is still refused below 4 dates');
ok(GUARD.refuse.usableDecisionDates === 4 && GUARD.refuse.medianUsableSymbols === 5 && GUARD.lowConfidence.completedTrades === 30 && GUARD.lowConfidence.usableDecisionDates === 12, 'thresholds read from GUARD');

// Feature: backtest, Property: guard monotonic - more dates, trades or symbols never worsen the Verdict
const rank = { ok: 0, 'low-confidence': 1, refused: 2 };
const cnt = fc.integer({ min: 0, max: 60 });
fc.assert(fc.property(
  fc.record({ usableDecisionDates: cnt, medianUsableSymbols: cnt, symbolsWithScore: cnt, completedTrades: cnt, spanYears: fc.integer({ min: 0, max: 10 }), oosDecisionDates: cnt }),
  fc.constantFrom('usableDecisionDates', 'medianUsableSymbols', 'symbolsWithScore', 'completedTrades', 'spanYears', 'oosDecisionDates'),
  fc.integer({ min: 0, max: 30 }),
  fc.integer({ min: 0, max: 60 }),
  (m, key, more, universeSize) => {
    const a = { ...m, universeSize };
    const b = { ...a, [key]: a[key] + more };
    return rank[verdict(b).level] <= rank[verdict(a).level];
  }
), { numRuns: 300 });

// Text modules and rng
ok(/cannot promise profit/.test(Disclaimer_Text) && /not investment advice/.test(Disclaimer_Text), 'disclaimer text');
ok(Non_Point_In_Time_List.length >= 8 && /restated/.test(Non_Point_In_Time_List[0]) && Non_Point_In_Time_List.some((t) => /survivorship/.test(t)), 'limitations list');
const a = createRng(7), b = createRng(7);
const sa = [a(), a(), a()], sb = [b(), b(), b()];
ok(JSON.stringify(sa) === JSON.stringify(sb) && sa.every((x) => x >= 0 && x < 1), 'rng is deterministic in [0,1)');
ok(JSON.stringify(createRng(8)()) !== JSON.stringify(sa[0]), 'different seeds differ');

console.log(fail ? `backtest-config-check: ${fail} FAILED` : 'backtest-config-check: all passed');
process.exit(fail ? 1 : 0);
