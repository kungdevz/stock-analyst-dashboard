// Backtest CLI (LOCAL ONLY: DynamoDB Local / AWS Emulator).
//   npm run backtest -- [options]      runs the Backtest_Engine over saved Period_Records and Yahoo prices, saves the run
//   npm run backtest -- --list         prints the saved runs and runs nothing
//   npm run backtest -- --signal       Signal_Diagnostics only (no strategy figures)
//   --out <file>                       also writes the report as markdown
// Exit codes: 0 done, 1 invalid setting (nothing saved), 2 refused (verdict `refused`, or no Local_Endpoint),
//             3 data or store failure.
// Needs DYNAMODB_ENDPOINT set to a Local_Endpoint (for example http://localhost:8000). Nothing is sent anywhere else.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { validate, marketOf } = require('../lib/backtest/config.js');
const { parse: parseRule } = require('../lib/backtest/rules.js');
const { runBacktest } = require('../lib/backtest/index.js');
const { createStore, isLocalEndpoint, BACKTEST_LOCAL_ONLY } = require('../lib/store.js');
const EXIT = { ok: 0, invalid: 1, refused: 2, failed: 3 };
// value options: option -> how it is read
const VALUE_OPTIONS = [
  'market', 'universe', 'from', 'to', 'entry', 'exit', 'rebalance', 'rebalance-mode', 'no-trade-band', 'static-sleeve',
  'weighting', 'fixed-weights', 'cash-target', 'max-deploy', 'contrib', 'contrib-amount', 'contrib-every', 'capital',
  'risk-free', 'max-positions', 'max-weight', 'commission-bps', 'slippage-bps', 'oos', 'seed', 'horizon', 'groups',
  'min-coverage', 'out'
];
const FLAG_OPTIONS = ['walk-forward', 'signal', 'list'];
class UsageError extends Error {
  constructor(setting, message) { super(message); this.setting = setting; }
}
// Never let an email address, cookie or crumb reach the output (Requirement 14.7).
function scrub(text) {
  return String(text)
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted]')
    .replace(/\b(cookie|set-cookie|crumb|authorization|token)\b(\s*[=:]\s*)[^\s;,]+/gi, '$1$2[redacted]')
    .replace(/\bA[1-3]=[^\s;,]+/g, '[redacted]');
}
function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new UsageError(a, `unexpected argument "${a}"`);
    const eq = a.indexOf('=');
    const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
    if (FLAG_OPTIONS.includes(name)) { opts[name] = true; continue; }
    if (!VALUE_OPTIONS.includes(name)) throw new UsageError(name, `unknown option --${name}`);
    let v = eq > 0 ? a.slice(eq + 1) : argv[++i];
    if (v === undefined || (eq < 0 && v.startsWith('--'))) throw new UsageError(name, `--${name} needs a value`);
    opts[name] = v;
  }
  return opts;
}
const num = (name, v) => {
  const n = Number(v);
  if (v === '' || !Number.isFinite(n)) throw new UsageError(name, `--${name} must be a number, got "${v}"`);
  return n;
};
// A rule is a compact expression or a JSON file.
function ruleOf(name, v) {
  let input = v;
  if (/\.json$/i.test(v)) {
    try { input = JSON.parse(fs.readFileSync(v, 'utf8')); } catch (e) { throw new UsageError(name, `--${name} file ${v}: ${e.message}`); }
  }
  try { return parseRule(input); } catch (e) { throw new UsageError(name, `--${name}: ${e.message}`); }
}
function jsonOf(name, v) {
  try { return JSON.parse(/\.json$/i.test(v) ? fs.readFileSync(v, 'utf8') : v); } catch (e) { throw new UsageError(name, `--${name} must be JSON or a .json file: ${e.message}`); }
}
function cadenceOf(name, v) {
  const m = /^(\d+)([dm])$/.exec(v);
  if (!m) throw new UsageError(name, `--${name} must look like 30d or 3m`);
  return { unit: m[2] === 'd' ? 'days' : 'months', n: Number(m[1]) };
}
// Builds the Run_Config from the options (only the settings that were given; defaults are filled by the engine).
function configFrom(opts) {
  const cfg = { strategy: {}, costs: {}, split: {}, contribution: {} };
  const st = cfg.strategy;
  if (opts.market) cfg.market = opts.market.toUpperCase();
  if (opts.universe) cfg.universe = opts.universe.split(',').map((s) => s.trim()).filter(Boolean);
  if (opts.from) cfg.from = opts.from;
  if (opts.to) cfg.to = opts.to;
  if (opts.entry) st.entry = ruleOf('entry', opts.entry);
  if (opts.exit) st.exit = ruleOf('exit', opts.exit);
  if (opts.rebalance) {
    if (opts.rebalance === 'signal') st.rebalance = { type: 'signal' };
    else {
      const c = cadenceOf('rebalance', opts.rebalance);
      st.rebalance = { type: 'periodic', unit: c.unit, every: c.n };
    }
  }
  if (opts['rebalance-mode']) st.rebalanceMode = opts['rebalance-mode'];
  if (opts['no-trade-band']) st.noTradeBand = num('no-trade-band', opts['no-trade-band']);
  if (opts['static-sleeve']) st.staticSleeve = jsonOf('static-sleeve', opts['static-sleeve']);
  if (opts.weighting || opts['fixed-weights']) {
    st.weighting = {};
    if (opts.weighting) st.weighting.method = opts.weighting;
    if (opts['fixed-weights']) { st.weighting.fixed = jsonOf('fixed-weights', opts['fixed-weights']); st.weighting.method = st.weighting.method || 'fixed'; }
  }
  if (opts['cash-target'] || opts['max-deploy']) {
    st.cash = {};
    if (opts['cash-target']) st.cash.target = num('cash-target', opts['cash-target']);
    if (opts['max-deploy']) st.cash.deploymentCap = num('max-deploy', opts['max-deploy']);
  }
  if (opts['max-positions']) st.maxPositions = num('max-positions', opts['max-positions']);
  if (opts['max-weight']) st.maxWeight = num('max-weight', opts['max-weight']);
  if (opts.contrib) cfg.contribution.plan = opts.contrib;
  if (opts['contrib-amount']) cfg.contribution.amount = num('contrib-amount', opts['contrib-amount']);
  if (opts['contrib-every']) cfg.contribution.every = cadenceOf('contrib-every', opts['contrib-every']);
  if (opts.capital) cfg.contribution.startingCapital = num('capital', opts.capital);
  if (opts['risk-free']) cfg.riskFree = num('risk-free', opts['risk-free']);
  if (opts['commission-bps']) cfg.costs.commissionBps = num('commission-bps', opts['commission-bps']);
  if (opts['slippage-bps']) cfg.costs.slippageBps = num('slippage-bps', opts['slippage-bps']);
  if (opts.oos) cfg.split.outOfSampleShare = num('oos', opts.oos);
  if (opts['walk-forward']) cfg.walkForward = true;
  if (opts.seed) cfg.seed = num('seed', opts.seed);
  if (opts.horizon) cfg.horizonDays = num('horizon', opts.horizon);
  if (opts.groups) cfg.groups = num('groups', opts.groups);
  if (opts['min-coverage']) cfg.minScoreCoverage = num('min-coverage', opts['min-coverage']);
  return cfg;
}
// ---- formatting
const na = 'n/a';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const pct = (v) => (isNum(v) ? `${(v * 100).toFixed(2)}%` : na);
const dec = (v, d = 2) => (isNum(v) ? v.toFixed(d) : na);
const money = (v) => (isNum(v) ? v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : na);
const count = (v) => (isNum(v) ? String(v) : na);
const FIGURES = [
  ['Total return (time-weighted)', 'timeWeightedReturn', pct], ['Money-weighted return (XIRR)', 'moneyWeightedReturn', pct],
  ['Annual return (CAGR)', 'annualReturn', pct], ['Annual volatility', 'annualVol', pct], ['Max drawdown', 'maxDrawdown', pct],
  ['Sharpe', 'sharpe', dec], ['Sortino', 'sortino', dec], ['Calmar', 'calmar', dec],
  ['Beta vs index', 'beta', dec], ['Alpha vs index (annual)', 'alpha', pct], ['Tracking error', 'trackingError', pct], ['Information ratio', 'informationRatio', dec],
  ['Trades (completed)', 'trades', count], ['Open trades', 'openTrades', count], ['Hit rate', 'hitRate', pct],
  ['Average net return per trade', 'avgNetReturn', pct], ['Average holding (days)', 'avgHoldingDays', (v) => dec(v, 0)],
  ['Final equity', 'finalEquity', money], ['Excess vs buy-and-hold', 'exReturnVsBuyHold', pct], ['Excess vs index', 'exReturnVsIndex', pct]
];
function ci(seg) {
  const c = seg.confidenceInterval;
  if (c && isNum(c.low) && isNum(c.high)) return `${pct(c.low)} to ${pct(c.high)} (${Math.round((c.level ?? 0.95) * 100)}%, ${c.periods} periods)`;
  return seg.confidenceIntervalReason ? `n/a (${seg.confidenceIntervalReason})` : na;
}
// The report: Verdict and reasons, Coverage_Report, Disclaimer_Text, signal summary, then the Requirement 10 figures.
// A refused run stops after the disclaimer and notes: no performance figure.
export function report(result, { signalOnly = false } = {}) {
  const L = [];
  const h = (t) => { L.push('', `## ${t}`); };
  const v = result.verdict || {};
  L.push(`# Backtest ${result.runId ? result.runId : ''}`.trim());
  if (result.createdAt) L.push(`Saved ${result.createdAt}`);
  if (result.catalogVersion) L.push(`Metric catalog version ${result.catalogVersion}`);
  h('Verdict');
  const LABELS = { ok: 'OK', 'low-confidence': 'Low confidence: illustrative, not evidence', refused: 'Refused: not enough data for a result' };
  L.push(`${LABELS[v.level] || v.level} (verdict: ${v.level})${v.level === 'refused' ? '. No performance figure is shown.' : ''}`);
  for (const r of v.reasons || []) L.push(`- ${r.message || `${r.name}: ${r.value} (limit ${r.limit})`}`);
  if (v.hint) L.push('', `What to do: ${v.hint}`);
  h('Coverage');
  const cov = result.coverage || {};
  const w = cov.window || {};
  L.push(`Rebalance dates scored: ${cov.usableDecisionDates ?? 0}.` + (w.firstDate ? ` Dates with at least ${w.minSymbols} scored stocks: ${w.firstDate} to ${w.lastDate}.` : ' No rebalance date had enough scored stocks.'));
  if (cov.warmup) L.push(`Price warm-up: the first ${cov.warmup.excludedTradingDays} trading days start the price indicators, so scoring can start on ${cov.warmup.firstEligibleDate ?? na}.`);
  const per = cov.perSymbol || [];
  L.push(`Stocks: ${per.length}, with at least one scored date: ${per.filter((s) => s.usableCount > 0).length}`);
  for (const s of per.slice(0, 40)) {
    L.push(`- ${s.symbol}: prices ${s.priceFrom ?? na} to ${s.priceTo ?? na}, ${s.fy} fiscal years and ${s.quarters} quarters saved, ${s.usableCount} dates scored (${s.firstUsable ?? na} to ${s.lastUsable ?? na})${s.excludedReason ? `; not scored: ${s.excludedReason}` : ''}`);
  }
  if (per.length > 40) L.push(`- ... ${per.length - 40} more stocks`);
  h('Disclaimer');
  L.push(result.disclaimer || '');
  for (const n of result.notes || []) L.push(`- ${n}`);
  if (v.level === 'refused') return L.join('\n');
  h('Signal summary');
  const sig = result.signal;
  if (!sig || sig.skipped) L.push(`Signal diagnostics skipped: ${sig?.skipped ?? na}`);
  else {
    const s = sig.summary || {};
    L.push(`Average IC: ${dec(s.averageIC, 3)}; top minus bottom spread: ${pct(s.topMinusBottom)}; signal hit rate: ${pct(s.signalHitRate)}`);
    for (const [name, ic] of Object.entries(s.sleeves || {})) L.push(`- ${name} average IC: ${dec(ic, 3)}`);
    if (sig.note) L.push(`Note: ${sig.note}`);
  }
  if (!signalOnly && result.strategy) {
    h('Strategy figures');
    const segs = result.strategy.segments || {};
    const cols = [['All', segs.all], ['In-sample', segs.inSample], ['Out-of-sample', segs.outOfSample]];
    for (const [label, seg] of cols) {
      L.push('', `### ${label}`);
      if (!seg || seg.empty) { L.push(`n/a${seg?.reason ? ` (${seg.reason})` : ''}`); continue; }
      for (const [name, key, fmt] of FIGURES) L.push(`- ${name}: ${fmt(seg[key])}`);
      L.push(`- Confidence interval (mean period return): ${ci(seg)}`);
    }
    const bm = result.strategy.benchmarks;
    if (bm?.buyHold?.all) L.push('', `Buy-and-hold: total return ${pct(bm.buyHold.all.timeWeightedReturn)}, max drawdown ${pct(bm.buyHold.all.maxDrawdown)}`);
    if (bm?.index?.all) L.push(`Index (${bm.index.symbol}): total return ${pct(bm.index.all.timeWeightedReturn)}, max drawdown ${pct(bm.index.all.maxDrawdown)}`);
    else if (bm?.index?.omitted) L.push(`Index benchmark omitted: ${bm.index.omitted}`);
    const c = result.strategy.costs;
    if (c) L.push(`Costs paid: ${money(c.paid)} (${pct(c.paidPctOfStart)} of start); final equity at 0x/1x/2x costs: ${money(c.finalEquity0x)} / ${money(c.finalEquity1x)} / ${money(c.finalEquity2x)}`);
    const wf = result.strategy.walkForward;
    if (wf) L.push(wf.refused ? `Walk-forward refused: ${wf.refused}` : `Walk-forward stitched test return: ${pct(wf.stitchedReturn)} over ${wf.windows.length} windows`);
  }
  h('Sample and testing');
  if (result.sample) L.push(`Decision_Dates ${result.sample.decisionDates}, symbols ${result.sample.symbols}, trades ${result.sample.trades}`);
  L.push(`Trial_Count: ${result.trialCount ?? 1}`);
  return L.join('\n');
}
function listReport(rows) {
  if (!rows.length) return 'No saved backtest runs.';
  const out = ['runId                                 createdAt                 mode      market  symbols  range                        verdict         total return  trials  catalog'];
  for (const r of rows) {
    const range = `${r.dateRange?.from ?? na}..${r.dateRange?.to ?? na}`;
    out.push([r.runId, r.createdAt, (r.mode || 'strategy').padEnd(9), String(r.market ?? na).padEnd(7), String(r.universeSize).padEnd(8), range.padEnd(28), String(r.verdict?.level ?? na).padEnd(15), pct(r.headline?.totalReturn).padEnd(13), String(r.trialCount).padEnd(6), r.catalogVersion ?? na].join('  '));
  }
  return out.join('\n');
}
// ---- default data loader: saved Period_Records from the store and Yahoo daily prices through lib/api.js
async function defaultLoadData({ store, symbols, staticSymbols, market, logger }) {
  const { createApi } = require('../lib/api.js');
  const metrics = await import('../src/metrics.js');
  const api = createApi({ store, logger });
  const indexOf = {};
  const priceOf = async (symbol) => {
    const r = await api.full(symbol);
    if (r.status !== 200) throw new Error(`prices for ${symbol}: ${r.body?.error || `status ${r.status}`}`);
    return r.body;
  };
  const inputs = {};
  for (const symbol of symbols) {
    const full = await priceOf(symbol);
    const { chart, priceCurrency, financialCurrency, fx, index } = full;
    inputs[symbol] = { base: { symbol, chart, priceCurrency, financialCurrency, fx, index }, records: await store.periods.list(symbol) };
    indexOf[symbol] = index;
  }
  const charts = {};
  for (const symbol of staticSymbols) charts[symbol] = (await priceOf(symbol)).chart;
  const indexChart = Object.values(indexOf).find((i) => i?.chart)?.chart ?? null;
  return { metrics, inputs, charts, indexChart };
}
// main: all I/O goes through the arguments so tests can inject a store, a data loader and the output.
export async function main({ argv = process.argv.slice(2), env = process.env, store, loadData, stdout = (s) => process.stdout.write(`${s}\n`), stderr = (s) => process.stderr.write(`${s}\n`) } = {}) {
  const out = (s) => stdout(scrub(s));
  const err = (s) => stderr(scrub(s));
  let opts;
  try { opts = parseArgs(argv); } catch (e) { err(`invalid setting ${e.setting}: ${e.message}`); return EXIT.invalid; }
  // Requirement 1.1 and 1.2: no Local_Endpoint, no network call at all.
  if (!store && !isLocalEndpoint(env.DYNAMODB_ENDPOINT)) { err(BACKTEST_LOCAL_ONLY); return EXIT.refused; }
  const st = store || createStore({ endpoint: env.DYNAMODB_ENDPOINT, logger: { ...console, log: () => {}, info: () => {} } });
  try {
    if (opts.list) {
      out(listReport(await st.backtests.list()));
      return EXIT.ok;
    }
    let runConfig;
    try { runConfig = configFrom(opts); } catch (e) { err(`invalid setting ${e.setting}: ${e.message}`); return EXIT.invalid; }
    if (!runConfig.market) runConfig.market = 'US';
    let universe = runConfig.universe;
    if (!universe) {
      universe = (await st.periods.symbols()).filter((s) => marketOf(s) === runConfig.market);
      if (!universe.length) { err(`invalid setting universe: no ${runConfig.market} symbol has saved Period_Records`); return EXIT.invalid; }
      runConfig.universe = universe;
    }
    const checked = validate(runConfig);
    if (!checked.valid) {
      for (const e of checked.errors) err(`invalid setting ${e.setting}: ${e.message}`);
      return EXIT.invalid;
    }
    await st.ensureTables();
    const staticSymbols = Object.keys(checked.config.strategy.staticSleeve).filter((s) => !universe.includes(s));
    const logger = { ...console, log: () => {}, info: () => {}, error: (m) => err(`warning: ${m}`) };
    const data = await (loadData || defaultLoadData)({ store: st, symbols: universe, staticSymbols, market: checked.config.market, logger });
    const result = runBacktest(runConfig, data);
    if (result.invalid) {
      for (const e of result.errors) err(`invalid setting ${e.setting}: ${e.message}`);
      return EXIT.invalid;
    }
    if (opts.signal) { delete result.strategy; result.mode = 'signal'; }
    const saved = await st.backtests.put(result);
    const text = report(saved, { signalOnly: Boolean(opts.signal) });
    out(text);
    if (opts.out) {
      fs.writeFileSync(opts.out, `${scrub(text)}\n`, 'utf8');
      out(`Report written to ${opts.out}`);
    }
    return saved.verdict.level === 'refused' ? EXIT.refused : EXIT.ok;
  } catch (e) {
    if (e.message === BACKTEST_LOCAL_ONLY) { err(BACKTEST_LOCAL_ONLY); return EXIT.refused; }
    err(`backtest failed: ${e.message}`);
    return EXIT.failed;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  require('dotenv').config({ quiet: true });
  main().then((code) => { process.exitCode = code; });
}
