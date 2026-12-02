// Backtest_API checks (Requirement 15) plus the infra guard (Requirement 1.3, 18.7).
// Needs DynamoDB Local and the AWS Emulator (signed-in session helper). Runs its own `node server.js` on a spare port
// (never port 3000) for the guard and signed-in paths; the 200/400/404/409 paths use an in-process api with throwaway
// tables and fixture data, so nothing is fetched from Yahoo and the user's saved runs are not touched.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dataFor, baseConfig } from './backtest-fixtures.mjs';
import { installFetchCookie } from './lib/session.mjs';
const require = createRequire(import.meta.url);
const { createStore } = require('../lib/store.js');
const { createApi } = require('../lib/api.js');
const { createHandler } = require('../lambda/handler.js');
const endpoint = process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000';
const run = crypto.randomBytes(3).toString('hex');
const tables = { cache: `bt-api-${run}-cache`, snapshots: `bt-api-${run}-snapshots`, users: `bt-api-${run}-users`, periods: `bt-api-${run}-periods`, backtests: `bt-api-${run}-backtests` };
let fail = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fail++; };
const quiet = { log() {}, error() {}, info() {} };
const realFetch = globalThis.fetch;
const PORT = 3100 + Math.floor(Math.random() * 800);
const BASE = `http://localhost:${PORT}`;
const NOT_LOCAL = 'Backtest storage is available only against DynamoDB Local';

const store = createStore({ endpoint, tables, logger: quiet });
const fixture = dataFor(8);
let release = null;
let gate = null; // when set, the loader waits for it
let loads = 0;
const loadData = async () => { loads++; if (gate) await gate; return fixture; };
const api = createApi({ store, logger: quiet, backtestLoadData: loadData });
const call = (method, path, body) => api.backtest({ method, path, body });
const PATH = '/api/backtest/runs';

let server;
try {
  await store.ensureTables();
  // ---- in-process: 200 start, list, get, delete
  const cfg = { ...baseConfig(8), seed: 5 };
  let r = await call('POST', PATH, cfg);
  ok(r.status === 200 && typeof r.body.runId === 'string' && r.body.verdict?.level, 'POST with a valid Run_Config returns 200 with { runId, verdict }');
  ok(Object.keys(r.body).sort().join() === 'runId,verdict', 'POST returns only runId and verdict');
  const runId = r.body.runId;
  r = await call('GET', PATH);
  ok(r.status === 200 && r.body.runs.length === 1 && r.body.runs[0].runId === runId, 'GET list returns the saved run');
  r = await call('GET', `${PATH}/${runId}`);
  ok(r.status === 200 && r.body.runId === runId, 'GET one run returns 200');
  ok(typeof r.body.disclaimer === 'string' && /cannot promise profit/.test(r.body.disclaimer), 'the result includes the Disclaimer_Text');
  ok(Array.isArray(r.body.nonPointInTime) && r.body.nonPointInTime.length > 0, 'the result includes the Non_Point_In_Time_List');
  ok(r.body.verdict && typeof r.body.verdict.level === 'string', 'the result includes the Verdict');
  r = await call('POST', PATH, { ...cfg, signalOnly: true });
  const sigRun = await call('GET', `${PATH}/${r.body.runId}`);
  ok(r.status === 200 && sigRun.body.mode === 'signal' && !sigRun.body.strategy, 'signalOnly saves a signal-mode run without strategy figures');
  r = await call('DELETE', `${PATH}/${runId}`);
  ok(r.status === 200, 'DELETE returns 200');
  r = await call('GET', `${PATH}/${runId}`);
  ok(r.status === 404, 'GET after DELETE returns 404');

  // ---- 400 invalid config (nothing saved), 404 unknown runId
  const before = (await call('GET', PATH)).body.runs.length;
  const loadsBefore = loads;
  r = await call('POST', PATH, { ...baseConfig(8), from: '2021-01-01', to: '2020-01-01' });
  ok(r.status === 400 && r.body.error && Array.isArray(r.body.errors) && r.body.errors.length > 0, 'POST with an invalid Run_Config returns 400 with the reasons');
  r = await call('POST', PATH, [1, 2]);
  ok(r.status === 400, 'POST with a non-object body returns 400');
  r = await call('POST', PATH, { ...baseConfig(8), strategy: { entry: { type: 'nonsense' } } });
  ok(r.status === 400, 'POST with an invalid rule returns 400');
  ok((await call('GET', PATH)).body.runs.length === before && loads === loadsBefore, 'a 400 saves nothing and loads no data');
  ok((await call('GET', `${PATH}/does-not-exist`)).status === 404, 'GET an unknown runId returns 404');
  ok((await call('DELETE', `${PATH}/does-not-exist`)).status === 404, 'DELETE an unknown runId returns 404');

  // ---- 409 single in-flight run
  gate = new Promise((res) => { release = res; });
  const first = call('POST', PATH, { ...cfg, seed: 6 });
  await new Promise((res) => setTimeout(res, 100));
  const second = await call('POST', PATH, { ...cfg, seed: 7 });
  ok(second.status === 409, 'a second POST while a Run is running returns 409');
  ok((await call('GET', PATH)).status === 200, 'reads still work while a Run is running');
  release(); gate = null;
  const firstDone = await first;
  ok(firstDone.status === 200, 'the first run still completes with 200');
  const third = await call('POST', PATH, { ...cfg, seed: 8 });
  ok(third.status === 200, 'a new POST is accepted once the run finished');
  // a failing run also frees the slot
  const bad = createApi({ store, logger: quiet, backtestLoadData: async () => { throw new Error('boom'); } });
  const f = await bad.backtest({ method: 'POST', path: PATH, body: cfg });
  ok(f.status === 502, 'a data failure returns 502');
  ok((await bad.backtest({ method: 'POST', path: PATH, body: cfg })).status === 502, 'a failed run frees the slot (no stuck 409)');

  // ---- readiness check (Requirement 29): read-only, never saved, shares the one-at-a-time slot
  const CHECK = '/api/backtest/check';
  const runsBefore = (await call('GET', PATH)).body.runs.length;
  r = await call('POST', CHECK, cfg);
  ok(r.status === 200 && ['ready', 'thin', 'blocked'].includes(r.body.readiness?.level) && Array.isArray(r.body.coverage?.perSymbol), `POST /check with a valid Run_Config returns 200 with a readiness level (${r.body.readiness?.level})`);
  ok(r.body.coverage.perSymbol.length === 8 && 'fy' in r.body.coverage.perSymbol[0] && 'priceFrom' in r.body.coverage.perSymbol[0], 'the check lists per-stock prices and saved statements');
  ok((await call('GET', PATH)).body.runs.length === runsBefore, 'a check saves no run');
  r = await call('POST', CHECK, { ...baseConfig(8), from: '2021-01-01', to: '2020-01-01' });
  ok(r.status === 400 && r.body.errors.every((e) => typeof e.setting === 'string' && typeof e.message === 'string'), 'POST /check with an invalid Run_Config returns 400 with { setting, message }');
  ok((await call('GET', CHECK)).status === 405, 'GET /check returns 405');
  gate = new Promise((res) => { release = res; });
  const busy = call('POST', PATH, { ...cfg, seed: 9 });
  await new Promise((res) => setTimeout(res, 100));
  ok((await call('POST', CHECK, cfg)).status === 409, 'a check while a Run is running returns 409');
  release(); gate = null;
  await busy;
  ok((await bad.backtest({ method: 'POST', path: CHECK, body: cfg })).status === 502, 'a check whose data load fails returns 502');
  {
    const noRecords = { ...fixture, inputs: Object.fromEntries(Object.entries(fixture.inputs).map(([k, v]) => [k, { ...v, records: [] }])) };
    const empty = createApi({ store, logger: quiet, backtestLoadData: async () => noRecords });
    const { minScoreCoverage: _m, ...defCov } = cfg;
    const e = await empty.backtest({ method: 'POST', path: CHECK, body: defCov });
    ok(e.status === 200 && e.body.readiness.level === 'blocked' && /npm run capture/.test(e.body.readiness.hint), 'a check for stocks with no saved statements is blocked and says to run npm run capture');
  }

  // ---- 403 on a non-local endpoint: no network call, no table access
  const remote = createStore({ endpoint: 'https://dynamodb.us-east-1.amazonaws.com', logger: quiet });
  const remoteApi = createApi({ store: remote, logger: quiet, backtestLoadData: loadData });
  const l0 = loads;
  for (const [m, p, b] of [['GET', PATH], ['POST', PATH, cfg], ['GET', `${PATH}/x`], ['DELETE', `${PATH}/x`], ['POST', '/api/backtest/check', cfg]]) {
    const x = await remoteApi.backtest({ method: m, path: p, body: b });
    ok(x.status === 403 && x.body.error === NOT_LOCAL, `${m} ${p === PATH ? 'list' : p.endsWith('check') ? 'check' : 'one'} against a non-local endpoint returns 403 with the exact error`);
  }
  ok(loads === l0, 'a 403 loads no data');

  // ---- the real Express server: the shared sign-in guard and signed-in routes
  server = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: String(PORT), NODE_NO_WARNINGS: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 100 && !log.includes('running on'); i++) await new Promise((res) => setTimeout(res, 100));
  ok(log.includes('running on'), 'the test server started on a spare port');
  const anon = async (method, path, body) => {
    const x = await realFetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', Origin: BASE }, body: body === undefined ? undefined : JSON.stringify(body) });
    return x.status;
  };
  ok((await anon('GET', PATH)) === 401, 'GET list without a session returns 401');
  ok((await anon('POST', PATH, cfg)) === 401, 'POST without a session returns 401');
  ok((await anon('GET', `${PATH}/x`)) === 401, 'GET one without a session returns 401');
  ok((await anon('DELETE', `${PATH}/x`)) === 401, 'DELETE without a session returns 401');
  ok((await anon('POST', '/api/backtest/check', cfg)) === 401, 'POST /check without a session returns 401');
  await installFetchCookie(BASE);
  const j = async (method, path, body) => {
    const x = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: x.status, body: await x.json().catch(() => null) };
  };
  r = await j('GET', PATH);
  ok(r.status === 200 && Array.isArray(r.body.runs), 'signed in: GET list returns 200 over HTTP');
  r = await j('GET', `${PATH}/does-not-exist`);
  ok(r.status === 404, 'signed in: GET an unknown runId returns 404 over HTTP');
  r = await j('DELETE', `${PATH}/does-not-exist`);
  ok(r.status === 404, 'signed in: DELETE an unknown runId returns 404 over HTTP');
  r = await j('POST', PATH, { market: 'US', universe: ['AAPL'], from: '2021-01-01', to: '2020-01-01' });
  ok(r.status === 400 && Array.isArray(r.body.errors), 'signed in: POST with an invalid Run_Config returns 400 over HTTP');
  ok(!/sd_session=|@example\.com/.test(log), 'the server log holds no cookie or email');

  // ---- Lambda parity: the route is absent from Lambda
  const lambda = createHandler({ store, auth: { enabled: true, owns: () => false, guard: async () => null }, logger: quiet });
  const ev = (method) => ({ rawPath: PATH, requestContext: { http: { method } }, cookies: ['sd_session=x'], body: method === 'POST' ? JSON.stringify(cfg) : undefined });
  const lg = await lambda(ev('GET'));
  const lp = await lambda(ev('POST'));
  ok(lg.statusCode === 404 && lp.statusCode === 404, 'Lambda answers 404 for the Backtest_API routes');
  ok((await call('GET', PATH)).status === 200, 'the same routes work on Express');

  // ---- infra guard: nothing backtest-related in template.yaml, lambda/ or the Lambda handler
  const bad2 = [];
  for (const f2 of ['template.yaml', 'lambda/handler.js', ...fs.readdirSync('lambda').filter((n) => n.endsWith('.js')).map((n) => `lambda/${n}`)]) {
    if (/backtest/i.test(fs.readFileSync(f2, 'utf8'))) bad2.push(f2);
  }
  ok(bad2.length === 0, `template.yaml and lambda/ contain no backtest resource or route${bad2.length ? ': ' + [...new Set(bad2)].join(', ') : ''}`);
} catch (e) {
  console.log(`FAIL unexpected error: ${e.stack || e.message}`);
  fail++;
} finally {
  if (server) server.kill();
  await store._dropTables().catch(() => {});
}
console.log(fail ? `\n${fail} FAILED` : '\nAll backtest API checks passed');
process.exit(fail ? 1 : 0);
