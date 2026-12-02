// Backtest form checks (Requirement 29), offline: no server, no browser, no database.
// The browser validator (src/backtest-validate.js) must give the same valid/invalid answer as the server's
// validate() on every edge case, every server setting must map to a form field, every form field must have help
// text, and every template must be a valid Run_Config.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { checkForm, ruleProblems, SETTING_FIELD, DEFAULTS as BROWSER_DEFAULTS, withDefaults as browserDefaults } from '../src/backtest-validate.js';
import { HELP, GUIDE_HTML } from '../src/backtest-help.js';
import { TEMPLATES } from '../src/backtest-templates.js';
const require = createRequire(import.meta.url);
const { validate, DEFAULTS, withDefaults } = require('../lib/backtest/config.js');
const catalog = require('../data/metrics-catalog.json');
let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };
const known = { categoryIds: new Set(catalog.categories.map((c) => c.id)), metricKeys: new Set(catalog.categories.flatMap((c) => c.metrics.map((m) => m.key))) };
const metric = catalog.categories[0].metrics[0].key;
const category = catalog.categories[0].id;

// ---- the browser defaults are the engine defaults
ok(JSON.stringify(BROWSER_DEFAULTS) === JSON.stringify(DEFAULTS), 'the browser DEFAULTS equal lib/backtest/config.js DEFAULTS');
ok(JSON.stringify(browserDefaults({})) === JSON.stringify(withDefaults({})), 'the browser withDefaults({}) equals the server one');

// ---- parity: same valid/invalid answer on edge cases
const U = ['AAPL', 'MSFT'];
const base = (over = {}) => ({ market: 'US', universe: U, ...over });
const st = (s) => base({ strategy: s });
const term = (t) => st({ entry: t });
const cases = [
  ['defaults', base()],
  ['TH market with .BK', { market: 'TH', universe: ['PTT.BK', 'AOT.BK'] }],
  ['bad market', base({ market: 'JP' })],
  ['empty universe', base({ universe: [] })],
  ['blank symbol', base({ universe: ['AAPL', ' '] })],
  ['TH symbol in a US run', base({ universe: ['AAPL', 'PTT.BK'] })],
  ['Tokyo symbol in a US run', base({ universe: ['7203.T'] })],
  ['US symbol in a TH run', { market: 'TH', universe: ['AAPL'] }],
  ['from after to', base({ from: '2025-01-01', to: '2024-01-01' })],
  ['from equals to', base({ from: '2024-01-01', to: '2024-01-01' })],
  ['bad date', base({ from: '2024/01/01' })],
  ['empty rule value', term({ field: 'health', op: '>=', value: null })],
  ['score threshold above 5', term({ field: 'health', op: '>=', value: 6 })],
  ['score threshold below 0', term({ field: 'sleeve:quality', op: '>=', value: -1 })],
  ['metric value may be above 5', term({ field: `value:${metric}`, op: '>', value: 50 })],
  ['metric score above 5', term({ field: `score:${metric}`, op: '>', value: 7 })],
  ['event move5d ok', term({ field: 'event:move5d', op: '<=', value: -2.5 })],
  ['event move5d outside 0..5 ok', term({ field: 'event:move5d', op: '<=', value: -9 })],
  ['event volumeSpike between', term({ field: 'event:volumeSpike', op: 'between', value: [1.5, 20] })],
  ['event bogus', term({ field: 'event:bogus', op: '<=', value: 1 })],
  ['category score ok', term({ field: `category:${category}`, op: '>=', value: 3 })],
  ['unknown field', term({ field: 'value:nope', op: '>', value: 1 })],
  ['unknown sleeve', term({ field: 'sleeve:growth', op: '>', value: 1 })],
  ['bad operator', term({ field: 'health', op: '=>', value: 3 })],
  ['between ok', term({ field: 'health', op: 'between', value: [2, 4] })],
  ['between low above high', term({ field: 'health', op: 'between', value: [4, 2] })],
  ['between missing high', term({ field: 'health', op: 'between', value: [2, null] })],
  ['empty group', term({ all: [] })],
  ['any group ok', term({ any: [{ field: 'health', op: '>=', value: 3 }, { field: 'sleeve:value', op: '>=', value: 3 }] })],
  ['atLeast in range', term({ atLeast: 2, of: [{ field: 'health', op: '>=', value: 3 }, { field: 'sleeve:value', op: '>=', value: 3 }] })],
  ['atLeast above the list', term({ atLeast: 3, of: [{ field: 'health', op: '>=', value: 3 }, { field: 'sleeve:value', op: '>=', value: 3 }] })],
  ['atLeast zero', term({ atLeast: 0, of: [{ field: 'health', op: '>=', value: 3 }] })],
  ['three levels ok', term({ all: [{ any: [{ all: [{ field: 'health', op: '>=', value: 3 }] }] }] })],
  ['four levels', term({ all: [{ any: [{ all: [{ any: [{ field: 'health', op: '>=', value: 3 }] }] }] }] })],
  ['bad exit nested value', st({ exit: { all: [{ field: 'health', op: '<', value: 'x' }] } })],
  ['periodic 36 months', st({ rebalance: { type: 'periodic', unit: 'months', every: 36 } })],
  ['periodic 37 months', st({ rebalance: { type: 'periodic', unit: 'months', every: 37 } })],
  ['periodic 756 days', st({ rebalance: { type: 'periodic', unit: 'days', every: 756 } })],
  ['periodic 757 days', st({ rebalance: { type: 'periodic', unit: 'days', every: 757 } })],
  ['periodic 0', st({ rebalance: { type: 'periodic', unit: 'months', every: 0 } })],
  ['periodic 1.5', st({ rebalance: { type: 'periodic', unit: 'months', every: 1.5 } })],
  ['signal trigger', st({ rebalance: { type: 'signal' } })],
  ['bad mode', st({ rebalanceMode: 'sometimes' })],
  ['band 1', st({ noTradeBand: 1 })],
  ['band 1.1', st({ noTradeBand: 1.1 })],
  ['band -0.1', st({ noTradeBand: -0.1 })],
  ['maxPositions 100', st({ maxPositions: 100 })],
  ['maxPositions 101', st({ maxPositions: 101 })],
  ['maxPositions 0', st({ maxPositions: 0 })],
  ['maxWeight 0', st({ maxWeight: 0 })],
  ['maxWeight 1', st({ maxWeight: 1 })],
  ['lag 5', st({ executionLag: 5 })],
  ['lag 6', st({ executionLag: 6 })],
  ['lag 0', st({ executionLag: 0 })],
  ['minHold -1', st({ minHoldingDays: -1 })],
  ['cooldown 2.5', st({ cooldownDays: 2.5 })],
  ['bad weighting', st({ weighting: { method: 'magic' } })],
  ['vol window 1', st({ weighting: { method: 'inverse-vol', volWindow: 1 } })],
  ['fixed ok', st({ weighting: { method: 'fixed', fixed: { AAPL: 0.5, MSFT: 0.5 } } })],
  ['fixed sum above 1', st({ weighting: { method: 'fixed', fixed: { AAPL: 0.7, MSFT: 0.5 } } })],
  ['fixed names outside the universe', st({ weighting: { method: 'fixed', fixed: { GOOG: 0.2 } } })],
  ['fixed empty', st({ weighting: { method: 'fixed', fixed: {} } })],
  ['fixed missing weight', st({ weighting: { method: 'fixed', fixed: { AAPL: null } } })],
  ['cash 1', st({ cash: { target: 1, deploymentCap: 1 } })],
  ['cash above 1', st({ cash: { target: 1.2, deploymentCap: 1 } })],
  ['cap 0', st({ cash: { target: 0, deploymentCap: 0 } })],
  ['sleeve ok', st({ staticSleeve: { BND: 0.2 } })],
  ['sleeve sum above 1', st({ staticSleeve: { BND: 0.7, TLT: 0.5 } })],
  ['sleeve wrong market', st({ staticSleeve: { 'PTT.BK': 0.2 } })],
  ['sleeve negative', st({ staticSleeve: { BND: -0.1 } })],
  ['commission 500', base({ costs: { commissionBps: 500 } })],
  ['commission 501', base({ costs: { commissionBps: 501 } })],
  ['slippage -1', base({ costs: { slippageBps: -1 } })],
  ['oos 0', base({ split: { outOfSampleShare: 0 } })],
  ['oos 1', base({ split: { outOfSampleShare: 1 } })],
  ['oos 0.5', base({ split: { outOfSampleShare: 0.5 } })],
  ['coverage 0', base({ minScoreCoverage: 0 })],
  ['coverage 1', base({ minScoreCoverage: 1 })],
  ['bad plan', base({ contribution: { plan: 'yearly' } })],
  ['dca ok', base({ contribution: { plan: 'dca', amount: 500, every: { unit: 'months', n: 1 } } })],
  ['negative amount', base({ contribution: { plan: 'dca', amount: -1 } })],
  ['negative capital', base({ contribution: { startingCapital: -5 } })],
  ['cadence 0', base({ contribution: { plan: 'dca', every: { unit: 'months', n: 0 } } })],
  ['cadence unit weeks', base({ contribution: { plan: 'dca', every: { unit: 'weeks', n: 1 } } })],
  ['riskFree -0.01', base({ riskFree: -0.01 })],
  ['seed 1.5', base({ seed: 1.5 })],
  ['horizon 0', base({ horizonDays: 0 })],
  ['groups 1', base({ groups: 1 })],
  ['groups 2', base({ groups: 2 })]
];
let valids = 0;
for (const [name, c] of cases) {
  const server = validate(c).valid;
  const browser = checkForm(c, known);
  if (server) valids++;
  ok(server === (browser.length === 0), `parity (${name}): server ${server ? 'valid' : 'invalid'}, browser ${browser.length ? 'invalid: ' + browser.map((p) => p.message).join(' | ') : 'valid'}`);
  for (const p of browser) ok(typeof p.field === 'string' && /^(f-|rule-|sleeve-)/.test(p.field) && typeof p.message === 'string' && p.message.length > 5, `parity (${name}): every browser problem names a form field and has a message`);
  for (const p of browser) ok(!/minScoreCoverage|noTradeBand|usableDecisionDates|Run_Config|\bundefined\b|NaN/.test(p.message), `parity (${name}): the message is plain words: ${p.message}`);
}
ok(cases.length >= 40 && valids >= 10 && cases.length - valids >= 30, `the parity table has ${cases.length} cases (${valids} valid, ${cases.length - valids} invalid)`);

// ---- rule problems carry the path of the bad condition
{
  const probs = ruleProblems({ all: [{ field: 'health', op: '>=', value: 3 }, { any: [{ field: 'health', op: '>=', value: null }] }] }, known);
  ok(probs.length === 1 && JSON.stringify(probs[0].path) === '[1,0]' && /condition 2\.1/.test(probs[0].message), `a rule problem names the nested condition path: ${JSON.stringify(probs)}`);
  const top = checkForm(term({ field: 'health', op: '>=', value: null }), known);
  ok(top.length === 1 && top[0].field === 'rule-entry' && /^Buy rule:/.test(top[0].message) && Array.isArray(top[0].path), 'an entry-rule problem is reported on rule-entry with a path');
  ok(checkForm({ market: 'US' }, known).length === 0, 'an empty Universe is allowed in the browser (the server uses every saved stock)');
  const msgs = checkForm(base({ from: '2025-01-01', to: '2024-01-01' }), known);
  ok(msgs.length === 1 && msgs[0].field === 'f-to' && msgs[0].message === 'The end date must be after the start date.', 'from after to says so in plain words on the end date');
  const fx = checkForm(st({ weighting: { method: 'fixed', fixed: { AAPL: 0.7, MSFT: 0.5 } } }), known);
  ok(fx.some((p) => p.field === 'f-fixed' && /add up to 1\.2; the total must be 1 or less/.test(p.message)), 'fixed weights above 1 give the total in the message');
}

// ---- every server setting maps to a form field
{
  const settings = new Set();
  for (const [, c] of cases) for (const e of validate(c).errors) settings.add(e.setting);
  const missing = [...settings].filter((s) => !SETTING_FIELD[s]);
  ok(missing.length === 0, `every server setting met in the cases maps to a form field (${missing.join(', ')})`);
  const src = fs.readFileSync(new URL('../lib/backtest/config.js', import.meta.url), 'utf8');
  const named = new Set([...src.matchAll(/bad\('([^']+)'/g)].map((m) => m[1]));
  for (const k of ['minHoldingDays', 'cooldownDays', 'commissionBps', 'slippageBps', 'entry', 'exit']) named.add(k);
  const unnamed = [...named].filter((s) => !SETTING_FIELD[s]);
  ok(unnamed.length === 0, `every setting name in lib/backtest/config.js maps to a form field (${unnamed.join(', ')})`);
  const html = fs.readFileSync(new URL('../backtest.html', import.meta.url), 'utf8');
  const absent = Object.values(SETTING_FIELD).filter((id) => !html.includes(`id="${id}"`));
  ok(absent.length === 0, `every mapped field exists in backtest.html (${absent.join(', ')})`);
}

// ---- every form field has help text
{
  const html = fs.readFileSync(new URL('../backtest.html', import.meta.url), 'utf8');
  const ids = [...html.matchAll(/id="(f-[a-z]+)"/g)].map((m) => m[1]);
  ok(ids.length >= 35, `backtest.html has ${ids.length} form fields`);
  const noHelp = [...ids, 'rule-entry', 'rule-exit', 'sleeve-rows'].filter((id) => !HELP[id] || !HELP[id].hint || !HELP[id].more);
  ok(noHelp.length === 0, `every form field has a hint and a longer explanation (${noHelp.join(', ')})`);
  ok(Object.values(HELP).every((h) => h.hint.length < 140), 'every hint is one short line');
  ok(/npm run capture/.test(GUIDE_HTML) && /point-in-time/.test(GUIDE_HTML) && /XIRR/.test(GUIDE_HTML) && /cannot promise profit/.test(GUIDE_HTML), 'the guide covers the data, the limits, how to read the result and the disclaimer');
}

// ---- templates are valid Run_Configs
{
  ok(TEMPLATES.map((t) => t.id).join() === 'custom,quality-hold,momentum,watchlist-dca,event-dip', 'the five templates are offered');
  for (const t of TEMPLATES) {
    const c = { ...t.config, market: 'US', universe: U };
    const v = validate(c);
    ok(v.valid, `template "${t.name}" is a valid Run_Config${v.valid ? '' : ': ' + JSON.stringify(v.errors)}`);
    ok(checkForm(c, known).length === 0, `template "${t.name}" passes the browser checks`);
    ok(typeof t.description === 'string' && t.description.length > 40, `template "${t.name}" has a description`);
  }
  ok(JSON.stringify(TEMPLATES[0].config) === '{}', 'the Custom template is the defaults');
  ok(TEMPLATES.find((t) => t.id === 'watchlist-dca').useWatchlist === true, 'the DCA template uses the watchlist');
}

if (fail) { console.log(`${fail} check(s) failed`); process.exit(1); }
console.log('backtest-form-check: all checks passed');
