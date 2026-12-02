// Backtest CLI checks: DynamoDB Local (throwaway tables) and fixture data, no Yahoo, no AWS.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dataFor, chartOf, closesFor, TS, symbolsOf } from './backtest-fixtures.mjs';
import { main } from '../scripts/backtest.mjs';
const require = createRequire(import.meta.url);
const { createStore } = require('../lib/store.js');
const endpoint = process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000';
const run = crypto.randomBytes(3).toString('hex');
const tables = { cache: `bt-cli-${run}-cache`, snapshots: `bt-cli-${run}-snapshots`, users: `bt-cli-${run}-users`, periods: `bt-cli-${run}-periods`, backtests: `bt-cli-${run}-backtests` };
let fail = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fail++; };
const store = createStore({ endpoint, tables, logger: { log() {}, error() {} } });
const universe = symbolsOf(8).join(',');
const fixture = dataFor(8);
let loads = 0;
const loadData = async () => { loads++; return fixture; };
async function cli(args, over = {}) {
  const out = [], err = [];
  const code = await main({ argv: args, env: { DYNAMODB_ENDPOINT: endpoint }, store, loadData, stdout: (s) => out.push(s), stderr: (s) => err.push(s), ...over });
  return { code, out: out.join('\n'), err: err.join('\n') };
}
const saved = async () => (await store.backtests.list()).length;
const at = (text, needle) => text.indexOf(needle);
const BASE = ['--universe', universe, '--min-coverage', '0.05'];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-cli-'));
try {
  await store.ensureTables();
  // ---- --list prints saved runs and writes nothing
  const CV = crypto.createHash('sha256').update(JSON.stringify(JSON.parse(fs.readFileSync(new URL('../data/metrics-catalog.json', import.meta.url), 'utf8')))).digest('hex').slice(0, 12);
  const seeded = await store.backtests.put({ schema: 1, catalogVersion: CV, config: { market: 'US', universe: ['A'], from: '2020-01-01', to: '2020-12-31' }, verdict: { level: 'ok', reasons: [] }, notes: [], strategy: { segments: { all: { totalReturn: 0.1 } } }, trialCount: 1 });
  let r = await cli(['--list']);
  ok(r.code === 0 && r.out.includes(seeded.runId) && r.out.includes('ok'), '--list prints the saved runs');
  ok(r.out.includes(CV), `--list prints the catalog version ${CV}`);
  ok((await saved()) === 1 && loads === 0, '--list saves nothing and loads no data (it runs nothing)');
  // ---- a full run: order Verdict -> Coverage -> Disclaimer -> signal -> figures, and it is saved
  const outFile = path.join(tmp, 'report.md');
  r = await cli([...BASE, '--seed', '777', '--out', outFile]);
  const o = r.out;
  ok(r.code === 0, `a run exits 0 (got ${r.code}) ${r.err}`);
  const order = ['## Verdict', '## Coverage', '## Disclaimer', '## Signal summary', '## Strategy figures'].map((h) => at(o, h));
  ok(order.every((x) => x >= 0) && order.every((x, i) => i === 0 || x > order[i - 1]), 'output order is Verdict, Coverage, Disclaimer, signal summary, then the figures');
  ok(/Trial_Count: \d/.test(o) && /Sharpe/.test(o) && /Max drawdown/.test(o) && /Hit rate/.test(o) && /Money-weighted/.test(o), 'the Requirement 10 figures and the Trial_Count are printed');
  ok((await saved()) === 2, 'the run is saved through the Backtest_Store');
  const rows = await store.backtests.list();
  const full = await store.backtests.get(rows[0].runId);
  ok(full.seed === 777 && full.config.universe.length === 8 && full.strategy && full.signal, 'the saved result holds the seed, the Universe, the strategy and the signal');
  ok(fs.existsSync(outFile) && fs.readFileSync(outFile, 'utf8').includes('## Verdict') && fs.readFileSync(outFile, 'utf8').includes('## Strategy figures'), '--out writes the markdown report');
  // ---- all the strategy options reach the Run_Config
  r = await cli([...BASE, '--entry', 'health >= 3.2', '--exit', 'health < 2.8', '--rebalance', '2m', '--rebalance-mode', 'rebalance-to-target', '--no-trade-band', '0.1',
    '--weighting', 'score', '--cash-target', '0.1', '--max-deploy', '0.5', '--contrib', 'dca', '--contrib-amount', '500', '--contrib-every', '1m', '--capital', '5000',
    '--risk-free', '0.02', '--max-positions', '5', '--max-weight', '0.3', '--commission-bps', '5', '--slippage-bps', '15', '--oos', '0.25', '--horizon', '126', '--groups', '4', '--walk-forward']);
  const cfg = (await store.backtests.get((await store.backtests.list())[0].runId)).config;
  ok(r.code === 0 && cfg.strategy.entry.value === 3.2 && cfg.strategy.exit.value === 2.8 && cfg.strategy.rebalance.every === 2 && cfg.strategy.weighting.method === 'score'
    && cfg.strategy.cash.target === 0.1 && cfg.strategy.cash.deploymentCap === 0.5 && cfg.contribution.plan === 'dca' && cfg.contribution.amount === 500 && cfg.contribution.startingCapital === 5000
    && cfg.riskFree === 0.02 && cfg.strategy.maxPositions === 5 && cfg.strategy.maxWeight === 0.3 && cfg.costs.commissionBps === 5 && cfg.costs.slippageBps === 15
    && cfg.split.outOfSampleShare === 0.25 && cfg.horizonDays === 126 && cfg.groups === 4 && cfg.walkForward === true, `the options reach the Run_Config (exit ${r.code} ${r.err})`);
  const ruleFile = path.join(tmp, 'entry.json');
  fs.writeFileSync(ruleFile, JSON.stringify({ field: 'health', op: '>=', value: 3.4 }));
  r = await cli([...BASE, '--entry', ruleFile, '--static-sleeve', '{}', '--rebalance', 'signal']);
  const cfg2 = (await store.backtests.get((await store.backtests.list())[0].runId)).config;
  ok(r.code === 0 && cfg2.strategy.entry.value === 3.4 && cfg2.strategy.rebalance.type === 'signal', 'a rule can come from a JSON file and the trigger can be signal-driven');
  // ---- --signal runs the diagnostics only
  let before = await saved();
  r = await cli([...BASE, '--signal']);
  ok(r.code === 0 && r.out.includes('## Signal summary') && !r.out.includes('## Strategy figures') && !/Sharpe|Max drawdown/.test(r.out), '--signal prints the diagnostics and no strategy figure');
  const sigRun = await store.backtests.get((await store.backtests.list())[0].runId);
  ok((await saved()) === before + 1 && sigRun.mode === 'signal' && !sigRun.strategy && sigRun.signal, '--signal saves a diagnostics-only result');
  // ---- invalid settings exit 1 and save nothing
  before = await saved();
  const loadsBefore = loads;
  const bad = [
    [['--max-weight', '5'], 'maxWeight'], [['--entry', 'foo >= 3'], 'entry'], [['--entry', 'health >= 9'], 'entry'], [['--weighting', 'magic'], 'weighting'],
    [['--commission-bps', '900'], 'commissionBps'], [['--rebalance', 'weekly'], 'rebalance'], [['--seed', 'abc'], 'seed'], [['--nope', '1'], 'nope'],
    [['--market', 'TH'], 'universe'], [['--max-deploy', '0'], 'cash.deploymentCap'], [['--contrib', 'weird'], 'contribution.plan']
  ];
  for (const [extra, setting] of bad) {
    r = await cli([...BASE, ...extra]);
    ok(r.code === 1 && r.err.includes(setting) && !r.out, `invalid ${extra.join(' ')} exits 1 naming ${setting}`);
  }
  ok((await saved()) === before && loads === loadsBefore, 'invalid settings save nothing and load no data');
  // ---- a refused run exits 2 and prints no performance figure
  const thin = dataFor(8);
  for (const s of symbolsOf(8)) thin.inputs[s].base.chart = chartOf(closesFor(1).slice(0, 100), TS.slice(0, 100));
  r = await cli(BASE, { loadData: async () => thin });
  ok(r.code === 2 && /refused/.test(r.out), 'a refused run exits 2 and prints the Verdict');
  ok(!r.out.includes('## Strategy figures') && !/Sharpe|Max drawdown|Total return|Hit rate|Final equity/.test(r.out), '  and prints no performance figure');
  ok(r.out.includes('## Coverage') && r.out.includes('## Disclaimer'), '  but still prints the Coverage_Report and the Disclaimer_Text');
  // ---- no email, cookie or crumb in any output
  const secret = 'Yahoo said: cookie=A3=d=AQABsecretvalue crumb: XyZ123abc for owner@example.com';
  r = await cli(BASE, { loadData: async () => { throw new Error(secret); } });
  const all = `${r.out}\n${r.err}`;
  ok(r.code === 3 && !/secretvalue|XyZ123abc|owner@example\.com/.test(all), 'a data failure exits 3 and prints no email, cookie or crumb');
  ok(!/@/.test(o) && !/cookie|crumb/i.test(o), 'a normal run output holds no email, cookie or crumb');
  // ---- no Local_Endpoint: refused before any network call (real process, no store injected)
  for (const env of [{ DYNAMODB_ENDPOINT: undefined }, { DYNAMODB_ENDPOINT: 'https://dynamodb.us-east-1.amazonaws.com' }]) {
    const e = { ...process.env, ...env };
    if (env.DYNAMODB_ENDPOINT === undefined) delete e.DYNAMODB_ENDPOINT;
    const p = spawnSync(process.execPath, ['scripts/backtest.mjs', '--list'], { env: e, encoding: 'utf8', cwd: path.resolve(import.meta.dirname, '..'), timeout: 20000 });
    ok(p.status === 2 && p.stderr.trim() === 'Backtest storage is available only against DynamoDB Local', `endpoint ${env.DYNAMODB_ENDPOINT ?? '(unset)'}: exit 2 and the exact error`);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
  await store._dropTables();
}
console.log(fail ? `\n${fail} FAILED` : '\nall passed');
process.exit(fail ? 1 : 0);
