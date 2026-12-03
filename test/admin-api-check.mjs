// Admin_API checks (Requirement 15.1): status codes 401/403/202/409/404 and the shape of every response.
// Needs DynamoDB Local and the AWS Emulator (Cognito, SQS). Starts its own `node server.js` on a spare
// port (3100-3899, never 3000) with test/lib/admin-capture-stub.cjs preloaded, so a started capture is
// fast and offline. Creates a throwaway admin in Cognito (deleted at the end); the shared suite user
// (test/lib/session.mjs) is the non-admin. The capture:* cache records are saved first and restored last.
// lib/admin.js, lib/capture-job.js and the other modules may not exist yet: missing modules fail checks, not the run.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import * as C from '@aws-sdk/client-cognito-identity-provider';
import { SQSClient, ReceiveMessageCommand, DeleteMessageCommand } from '@aws-sdk/client-sqs';
import { sessionCookie } from './lib/session.mjs';
const require = createRequire(import.meta.url);
const awsLocal = require('../lib/aws-local.js');
const { createStore } = require('../lib/store.js');

const endpoint = process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000';
const env = JSON.parse(fs.readFileSync('env.auth.local.json', 'utf8'));
const { agent, ca, ...sdk } = awsLocal.localAwsConfig();
const cog = new C.CognitoIdentityProviderClient(sdk);
const sqs = new SQSClient(sdk);
const quiet = { log() {}, error() {}, info() {} };
const store = createStore({ endpoint, logger: quiet });
const realFetch = globalThis.fetch;
const PORT = 3100 + Math.floor(Math.random() * 800);
const BASE = `http://localhost:${PORT}`;
const tag = crypto.randomBytes(3).toString('hex');
const ADMIN_EMAIL = `admin-api-${tag}@example.com`;
let fail = 0;
const ok = (c, m, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}${d && !c ? ' - ' + d : ''}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tryRequire = (p) => { try { return require(p); } catch (e) { return { __missing: e.message }; } };

const GET_ROUTES = ['/api/admin/system', '/api/admin/capture', '/api/admin/jobs', '/api/admin/tracked'];
const RUN = '/api/admin/capture/run';
const CLEAR = '/api/admin/capture/resume/clear';
const ALL = [...GET_ROUTES.map((p) => ['GET', p]), ['POST', RUN], ['POST', CLEAR]];

// ---- HTTP with an explicit session cookie (never the global fetch) ----
async function call(cookie, method, p, { body, origin = BASE } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = `sd_session=${cookie}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (origin && method !== 'GET') headers.Origin = origin;
  const r = await realFetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* empty */ }
  return { status: r.status, body: json, text };
}

// ---- throwaway admin session (same flow as test/auth-check.mjs) ----
async function nextCode(email, trigger) {
  const end = Date.now() + 60000;
  while (Date.now() < end) {
    const r = await sqs.send(new ReceiveMessageCommand({ QueueUrl: env.CODES_QUEUE_URL, MaxNumberOfMessages: 10, WaitTimeSeconds: 2, VisibilityTimeout: 0 }));
    for (const m of r.Messages || []) {
      const msg = JSON.parse(m.Body);
      if ((msg.email || '').toLowerCase() === email && msg.triggerSource === trigger) {
        await sqs.send(new DeleteMessageCommand({ QueueUrl: env.CODES_QUEUE_URL, ReceiptHandle: m.ReceiptHandle }));
        return msg.code;
      }
    }
  }
  throw new Error(`no ${trigger} code for ${email}`);
}
async function postJar(p, body, jar) {
  const headers = { 'Content-Type': 'application/json', Origin: BASE };
  const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  if (cookie) headers.Cookie = cookie;
  const r = await realFetch(BASE + p, { method: 'POST', headers, body: JSON.stringify(body) });
  for (const sc of r.headers.getSetCookie()) {
    const [pair] = sc.split(';');
    const i = pair.indexOf('=');
    jar[pair.slice(0, i)] = pair.slice(i + 1);
  }
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function adminSession() {
  await cog.send(new C.AdminCreateUserCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: ADMIN_EMAIL, DesiredDeliveryMediums: ['EMAIL'],
    UserAttributes: [{ Name: 'email', Value: ADMIN_EMAIL }, { Name: 'email_verified', Value: 'true' }] }));
  await cog.send(new C.AdminSetUserMFAPreferenceCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: ADMIN_EMAIL, EmailMfaSettings: { Enabled: true, PreferredMfa: true } }));
  await cog.send(new C.AdminAddUserToGroupCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: ADMIN_EMAIL, GroupName: 'admin' }));
  const temp = await nextCode(ADMIN_EMAIL, 'CustomEmailSender_AdminCreateUser');
  const jar = {};
  const pw = `Admin-${tag}-${crypto.randomBytes(6).toString('base64url')}!9a`;
  let r = await postJar('/api/auth/signin', { email: ADMIN_EMAIL, password: temp }, jar);
  if (r.body?.next !== 'new-password') throw new Error(`admin first sign-in: ${r.status} ${JSON.stringify(r.body)}`);
  r = await postJar('/api/auth/new-password', { newPassword: pw }, jar);
  if (r.body?.next !== 'otp') throw new Error(`admin new password: ${r.status} ${JSON.stringify(r.body)}`);
  r = await postJar('/api/auth/otp', { code: await nextCode(ADMIN_EMAIL, 'CustomEmailSender_Authentication') }, jar);
  if (r.status !== 200 || !jar.sd_session) throw new Error(`admin otp: ${r.status}`);
  return jar.sd_session;
}

// ---- cache records the checks touch: saved first, restored last ----
const KEYS = ['capture:progress', 'capture:resume', 'capture:runs', 'capture:last-run', 'capture:log'];
const saved = {};
const setKey = (k, v) => store.put(k, v, 3600);
const getKey = (k) => store.get(k, Number.MAX_SAFE_INTEGER);

const secretShapes = (text, extra) => {
  const hits = [];
  if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(text)) hits.push('email');
  if (/AKIA[0-9A-Z]{12,}/.test(text)) hits.push('access key id');
  if (/eyJ[\w-]{10,}\.[\w-]{10,}\./.test(text)) hits.push('jwt');
  if (/sd_session|sd_pending|set-cookie/i.test(text)) hits.push('cookie');
  for (const v of extra) if (v && text.includes(v)) hits.push('known secret value');
  return hits;
};

async function waitFor(fn, ms, step = 150) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(step);
  }
}

let server;
let adminCookie = null;
let userCookie = null;
try {
  for (const k of KEYS) saved[k] = await getKey(k).catch(() => null);

  server = spawn(process.execPath, ['--require', path.resolve('test/lib/admin-capture-stub.cjs'), 'server.js'],
    { env: { ...process.env, PORT: String(PORT), NODE_NO_WARNINGS: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 160 && !log.includes('running on'); i++) await sleep(100);
  ok(log.includes('running on'), `the test server started on spare port ${PORT}`);

  // ---- 401: no session
  for (const [m, p] of ALL) {
    const r = await call(null, m, p);
    ok(r.status === 401, `no session: ${m} ${p} -> 401`, String(r.status));
  }

  userCookie = await sessionCookie(BASE);
  adminCookie = await adminSession();
  const secretValues = [adminCookie, userCookie, ...Object.entries(env).filter(([k, v]) => /secret|key|token|password/i.test(k) && typeof v === 'string' && v.length > 8).map(([, v]) => v)];

  // ---- 403: non-admin, and nothing changes
  const marker = { symbol: 'KEEP', index: 1, savedAt: 1 };
  await setKey('capture:resume', marker);
  await setKey('capture:progress', null);
  const runsBefore = JSON.stringify(await getKey('capture:runs'));
  for (const [m, p] of ALL) {
    const r = await call(userCookie, m, p);
    ok(r.status === 403, `non-admin: ${m} ${p} -> 403`, String(r.status));
  }
  ok(JSON.stringify(await getKey('capture:resume')) === JSON.stringify(marker), 'non-admin: the resume point is unchanged');
  ok((await getKey('capture:progress')) === null && JSON.stringify(await getKey('capture:runs')) === runsBefore, 'non-admin: no capture was started');

  // ---- wrong Origin on an unsafe route is rejected before any action
  let r = await call(adminCookie, 'POST', CLEAR, { origin: 'https://evil.example' });
  ok(r.status === 403, 'admin: POST resume/clear from another origin -> 403', String(r.status));
  r = await call(adminCookie, 'POST', RUN, { origin: 'https://evil.example' });
  ok(r.status === 403, 'admin: POST capture/run from another origin -> 403', String(r.status));
  ok(JSON.stringify(await getKey('capture:resume')) === JSON.stringify(marker) && (await getKey('capture:progress')) === null, 'a blocked origin changes nothing');

  // ---- GET /api/admin/system
  r = await call(adminCookie, 'GET', '/api/admin/system');
  const sys = r.body || {};
  ok(r.status === 200, 'admin: GET system -> 200', String(r.status));
  const h = sys.health || {};
  for (const k of ['dynamodb', 'cognito', 'yahoo']) {
    ok(h[k] && ['ok', 'failed'].includes(h[k].status) && typeof h[k].ms === 'number', `system: health.${k} has { status, ms }`, JSON.stringify(h[k]));
    ok(h[k]?.status !== 'failed' || (typeof h[k].error === 'string' && h[k].error.length > 0), `system: a failed health.${k} names its error`);
  }
  ok(h.dynamodb?.status === 'ok' && h.dynamodb.local === true && typeof h.dynamodb.host === 'string' && typeof h.dynamodb.port === 'number', 'system: dynamodb reports host, port and local: true for DynamoDB Local', JSON.stringify(h.dynamodb));
  ok(Array.isArray(sys.tables) && sys.tables.length === 6 && sys.tables.every((t) => typeof t.name === 'string' && ('itemCount' in t) && (t.itemCount === null ? typeof t.error === 'string' : Number.isInteger(t.itemCount))), 'system: tables has six entries with name and itemCount (null plus an error name on failure)');
  ok(typeof sys.catalogVersion === 'string' && sys.catalogVersion.length > 0, 'system: catalogVersion');
  ok(typeof sys.serverStartedAt === 'string' && !Number.isNaN(Date.parse(sys.serverStartedAt)), 'system: serverStartedAt is a date');
  ok(sys.nodeVersion === process.version, 'system: nodeVersion matches process.version', String(sys.nodeVersion));
  ok(sys.runtime === 'server', 'system: runtime is server on Express (the Admin page hides re-capture when it says lambda)', String(sys.runtime));
  ok(r.text && secretShapes(r.text, secretValues).length === 0, 'system: no email, key, token or cookie in the body', secretShapes(r.text || '', secretValues).join());

  // ---- failing and slow dependencies (in-process, injected)
  {
    const adminMod = tryRequire('../lib/admin.js');
    ok(!adminMod.__missing && typeof adminMod.createAdminRoutes === 'function', 'lib/admin.js exports createAdminRoutes', adminMod.__missing || '');
    if (typeof adminMod.createAdminRoutes === 'function') {
      const jobsMod = tryRequire('../lib/jobs.js');
      const jobs = jobsMod.createJobRegistry ? jobsMod.createJobRegistry() : undefined;
      const sess = { email: 'x', isAdmin: true };
      const build = (s) => adminMod.createAdminRoutes({ store: s, logger: quiet, jobs, captureJob: {}, auth: { enabled: false } });
      const failing = build({ ...store, ping: () => Promise.reject(Object.assign(new Error('refused'), { name: 'ConnectionRefused' })) });
      const a = await failing['GET /api/admin/system']({ method: 'GET', path: '/api/admin/system' }, sess).catch((e) => ({ status: 0, body: { thrown: e.message } }));
      ok(a.status === 200 && a.body.health?.dynamodb?.status === 'failed' && a.body.health.dynamodb.error === 'ConnectionRefused', 'a failing DynamoDB check reports failed with the error name', JSON.stringify(a.body?.health?.dynamodb));
      ok(a.body?.health?.cognito && a.body?.health?.yahoo && Array.isArray(a.body?.tables), 'a failing check does not remove the other results');
      const slow = build({ ...store, ping: () => new Promise(() => {}) });
      const t0 = Date.now();
      const b = await slow['GET /api/admin/system']({ method: 'GET', path: '/api/admin/system' }, sess).catch((e) => ({ status: 0, body: { thrown: e.message } }));
      const dt = Date.now() - t0;
      ok(b.body?.health?.dynamodb?.status === 'failed' && b.body.health.dynamodb.error === 'timeout', 'a hanging dependency reports failed with error "timeout"', JSON.stringify(b.body?.health?.dynamodb));
      ok(dt < 5000, `the health route answers within the timeout (${dt} ms)`);
    }
  }

  // ---- GET /api/admin/capture
  await setKey('capture:progress', null);
  r = await call(adminCookie, 'GET', '/api/admin/capture');
  const cap = r.body || {};
  ok(r.status === 200, 'admin: GET capture -> 200', String(r.status));
  ok(['lastRun', 'resume', 'progress'].every((k) => k in cap) && Array.isArray(cap.runs) && cap.runs.length <= 20, 'capture: { lastRun, resume, progress, runs (max 20) }');
  ok(cap.resume?.symbol === 'KEEP', 'capture: resume shows the saved resume point');
  ok(Array.isArray(cap.periods) && cap.periods.every((p) => typeof p.symbol === 'string' && Number.isInteger(p.fiscalYearCount) && Number.isInteger(p.quarterCount) && ('latestPeriod' in p)), 'capture: periods have { symbol, fiscalYearCount, quarterCount, latestPeriod }');
  // Requirement 11.5: a server-started run records the administrator's email in startedBy; every other email,
// key, token or cookie is still forbidden in the capture response (Requirement 13.2, 13.4).
  const capNoStartedBy = JSON.stringify({ ...cap, runs: (cap.runs || []).map(({ startedBy, ...run }) => run) });
  ok(r.text && secretShapes(capNoStartedBy, secretValues).length === 0, 'capture: no email, key, token or cookie in the body (startedBy excepted)', secretShapes(capNoStartedBy, secretValues).join());

  // ---- GET /api/admin/tracked
  r = await call(adminCookie, 'GET', '/api/admin/tracked');
  const tr = r.body || {};
  ok(r.status === 200, 'admin: GET tracked -> 200', String(r.status));
  ok(Array.isArray(tr.symbols) && tr.total === tr.symbols.length && tr.symbols.every((s) => typeof s.symbol === 'string' && typeof s.source === 'string' && (s.lastCapture === null || typeof s.lastCapture === 'string') && Object.keys(s).sort().join() === 'exchange,fiscalYearCount,lastCapture,lastResult,latestPeriod,market,quarterCount,source,symbol'), 'tracked: { symbols: [{ symbol, market, exchange, source, fiscalYearCount, quarterCount, latestPeriod, lastCapture, lastResult }], total }');
  ok(tr.symbols?.every((s) => /^(watchlist \(\d+ users?\)|peer of .+)$/.test(s.source)), 'tracked: sources read "watchlist (N users)" or "peer of X"');
  ok(r.text && !/@/.test(r.text), 'tracked: no email address in the body');

  // ---- GET /api/admin/jobs (idle)
  await setKey('capture:progress', null);
  r = await call(adminCookie, 'GET', '/api/admin/jobs');
  ok(r.status === 200 && r.body?.capture && r.body?.backtest, 'admin: GET jobs -> 200 with capture and backtest entries', String(r.status));
  ok(r.body?.capture?.running === false && r.body?.backtest?.running === false, 'jobs: both idle when nothing runs');
  ok(typeof r.body?.capture?.stale === 'boolean' || r.body?.capture?.stale === undefined, 'jobs: capture.stale is a boolean when present');

  // ---- start capture: 202, running with progress, 409 for a second start, records afterwards
  await setKey('capture:resume', null);
  await setKey('capture:runs', []);
  r = await call(adminCookie, 'POST', RUN);
  ok(r.status === 202 && typeof r.body?.runId === 'string' && r.body.runId.length > 0, 'admin: POST capture/run -> 202 with a runId', `${r.status} ${r.text}`);
  const second = await call(adminCookie, 'POST', RUN);
  ok(second.status === 409, 'a second start while a capture runs -> 409', String(second.status));
  await setKey('capture:resume', marker);
  const clearBusy = await call(adminCookie, 'POST', CLEAR);
  ok(clearBusy.status === 409, 'resume/clear while a capture runs -> 409', String(clearBusy.status));
  ok(JSON.stringify(await getKey('capture:resume')) === JSON.stringify(marker), 'resume/clear while running leaves the resume point unchanged');
  const running = await waitFor(async () => {
    const j = await call(adminCookie, 'GET', '/api/admin/jobs');
    const c = j.body?.capture;
    return c?.running && c.progress && Number.isInteger(c.progress.index) && typeof c.progress.total === 'number' ? j.body : null;
  }, 15000, 100);
  ok(Boolean(running), 'jobs: capture shows running with progress { index, total, symbol }', JSON.stringify(running));
  ok(running?.capture?.source === 'server' && typeof running?.capture?.startedAt === 'number', 'jobs: running capture reports source "server" and startedAt', JSON.stringify(running?.capture));
  const midCap = (await call(adminCookie, 'GET', '/api/admin/capture')).body;
  ok(midCap?.progress === null || (midCap?.progress && midCap.progress.source === 'server'), 'capture: progress is the live Progress_Record while running');
  const ended = await waitFor(async () => {
    const j = await call(adminCookie, 'GET', '/api/admin/jobs');
    return j.body?.capture?.running === false ? j.body : null;
  }, 60000, 300);
  ok(Boolean(ended), 'the started capture ends and jobs reports idle');
  ok((await getKey('capture:progress')) === null, 'after the run the Progress_Record is null');
  const after = (await call(adminCookie, 'GET', '/api/admin/capture')).body;
  ok(after?.runs?.length >= 1 && after.runs[0].source === 'server' && after.runs[0].startedBy === ADMIN_EMAIL, 'the Run_Record has source "server" and startedBy = the administrator');
  ok(after?.lastRun && typeof after.lastRun.startedAt === 'number' && typeof after.lastRun.done === 'number', 'capture: lastRun now holds the finished run');
  r = await call(adminCookie, 'POST', RUN);
  ok(r.status === 202, 'a new start is accepted once the run has ended', String(r.status));
  await waitFor(async () => (await call(adminCookie, 'GET', '/api/admin/jobs')).body?.capture?.running === false, 60000, 300);

  // ---- a capture running in another process (CLI) blocks start; a stale one does not
  await setKey('capture:progress', { startedAt: Date.now() - 1000, index: 4, total: 40, symbol: 'KBANK', source: 'cli', heartbeatAt: Date.now() });
  r = await call(adminCookie, 'POST', RUN);
  ok(r.status === 409, 'a fresh CLI Progress_Record makes start return 409', String(r.status));
  const jf = (await call(adminCookie, 'GET', '/api/admin/jobs')).body;
  ok(jf?.capture?.running === true && jf.capture.source === 'cli' && jf.capture.progress?.index === 4 && jf.capture.progress?.total === 40, 'jobs: a fresh CLI record reports running with its progress', JSON.stringify(jf?.capture));
  await setKey('capture:progress', { startedAt: Date.now() - 600000, index: 4, total: 40, symbol: 'KBANK', source: 'cli', heartbeatAt: Date.now() - 5 * 60 * 1000 });
  const js = (await call(adminCookie, 'GET', '/api/admin/jobs')).body;
  ok(js?.capture?.stale === true && js.capture.running === false, 'jobs: a heartbeat older than 3 minutes reports stale, not running', JSON.stringify(js?.capture));
  r = await call(adminCookie, 'POST', RUN);
  ok(r.status === 202, 'a stale Progress_Record does not block start', String(r.status));
  await waitFor(async () => (await call(adminCookie, 'GET', '/api/admin/jobs')).body?.capture?.running === false, 60000, 300);
  await setKey('capture:progress', null);

  // ---- clear resume point when idle
  await setKey('capture:resume', marker);
  r = await call(adminCookie, 'POST', CLEAR);
  ok(r.status === 200, 'resume/clear when idle -> 200', `${r.status} ${r.text}`);
  ok((await getKey('capture:resume')) === null, 'resume/clear sets the resume point to null');

  // ---- jobs lists the backtest too (best effort to see it running)
  {
    const bt = realFetch(`${BASE}/api/backtest/runs`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: `sd_session=${adminCookie}`, Origin: BASE },
      body: JSON.stringify({ market: 'US', universe: ['AAPL', 'MSFT', 'GOOG', 'AMZN', 'META', 'NVDA', 'TSLA', 'NFLX'], from: '2015-01-01', to: '2020-01-01' }) }).then((x) => x.status).catch(() => 0);
    let seen = false; let done = false;
    bt.then(() => { done = true; });
    while (!seen && !done) {
      const j = (await call(adminCookie, 'GET', '/api/admin/jobs')).body;
      if (j?.backtest?.running === true) { seen = true; ok(typeof j.backtest.startedAt === 'number', 'jobs: a running backtest reports startedAt'); }
      else await sleep(60);
    }
    if (!seen) console.log('SKIP jobs: the backtest ended before it could be seen running');
    await bt;
    const j = (await call(adminCookie, 'GET', '/api/admin/jobs')).body;
    ok(j?.backtest && typeof j.backtest.running === 'boolean', 'jobs: backtest entry has a running flag');
  }

  // ---- activity log, step fields, tracked rows, stock data and re-capture (task 16.3)
  {
    const LOG = '/api/admin/capture/log';
    const SYM = `ZADM${tag.toUpperCase()}`;
    const STOCK = (s) => `/api/admin/stocks/${encodeURIComponent(s)}`;
    const RECAP = (s) => `${STOCK(s)}/capture`;
    // guards for the new routes
    for (const [m, p] of [['GET', LOG], ['GET', STOCK(SYM)], ['POST', RECAP(SYM)]]) {
      const none = await call(null, m, p);
      ok(none.status === 401, `no session: ${m} ${p.replace(SYM, ':symbol')} -> 401`, String(none.status));
      const usr = await call(userCookie, m, p);
      ok(usr.status === 403, `non-admin: ${m} ${p.replace(SYM, ':symbol')} -> 403`, String(usr.status));
    }
    // activity log: written by the stub capture run earlier in this check
    const lg = await call(adminCookie, 'GET', LOG);
    ok(lg.status === 200 && Array.isArray(lg.body?.events), 'GET capture/log -> 200 { events }', `${lg.status} ${lg.text}`);
    const evs = lg.body?.events || [];
    ok(evs.length > 0 && evs.length <= 200, `the log holds the events of the last run (got ${evs.length})`);
    ok(evs.every((e) => typeof e.at === 'number' && e.symbol && e.market && e.step && typeof e.detail === 'string'), 'each event has at, symbol, market, step and detail');
    ok(evs.every((e, i) => i === 0 || evs[i - 1].at >= e.at), 'events are newest first');
    ok(secretShapes(lg.text, secretValues).length === 0, 'the log response holds no secret or email', secretShapes(lg.text, secretValues).join());
    // jobs passes the Step_Record fields through
    await setKey('capture:progress', { startedAt: Date.now() - 5000, index: 2, total: 40, symbol: 'KBANK.BK', source: 'cli', heartbeatAt: Date.now(), step: 'scoring', stepStartedAt: Date.now() - 1000, market: 'TH', exchange: 'SET', periodIndex: 3, periodTotal: 9, periodName: 'FY2024', okCount: 2, failedCount: 0, writtenCount: 7, budgetLeftMs: 120000 });
    const jb = (await call(adminCookie, 'GET', '/api/admin/jobs')).body?.capture?.progress || {};
    ok(jb.step === 'scoring' && jb.market === 'TH' && jb.exchange === 'SET' && jb.periodIndex === 3 && jb.periodTotal === 9 && jb.periodName === 'FY2024' && jb.okCount === 2 && jb.failedCount === 0 && jb.writtenCount === 7 && jb.budgetLeftMs === 120000 && typeof jb.stepStartedAt === 'number' && typeof jb.heartbeatAt === 'number', 'jobs: the Step_Record fields are passed through', JSON.stringify(jb));
    await setKey('capture:progress', { startedAt: Date.now(), index: 1, total: 4, symbol: 'AAA', source: 'cli', heartbeatAt: Date.now() });
    const plain = (await call(adminCookie, 'GET', '/api/admin/jobs')).body?.capture?.progress || {};
    ok(plain.index === 1 && plain.step === null, 'jobs: a record without step fields still shows the position, with step null');
    // a fresh foreign capture blocks a re-capture; nothing changes
    const blockedRec = await call(adminCookie, 'POST', RECAP('AAA'));
    ok(blockedRec.status === 409, 're-capture while a fresh foreign capture runs -> 409', String(blockedRec.status));
    await setKey('capture:progress', null);
    // tracked rows
    const tr = await call(adminCookie, 'GET', '/api/admin/tracked');
    const rows = tr.body?.symbols || [];
    const rowKeys = ['symbol', 'market', 'exchange', 'source', 'fiscalYearCount', 'quarterCount', 'latestPeriod', 'lastCapture', 'lastResult'];
    ok(tr.status === 200 && rows.every((x) => JSON.stringify(Object.keys(x).sort()) === JSON.stringify([...rowKeys].sort())), 'tracked: each row holds symbol, market, exchange, source, fiscalYearCount, quarterCount, latestPeriod, lastCapture, lastResult', JSON.stringify(rows[0]));
    ok(rows.every((x) => ['TH', 'US', 'OTHER'].includes(x.market)), 'tracked: market is TH, US or OTHER');
    ok(secretShapes(tr.text, secretValues).length === 0, 'tracked: no email or secret in the response', secretShapes(tr.text, secretValues).join());
    // stock route
    const bad = await call(adminCookie, 'GET', STOCK('bad!sym'));
    ok(bad.status === 400, 'stock: an invalid symbol -> 400', String(bad.status));
    const unknown = await call(adminCookie, 'GET', STOCK(`ZNONE${tag.toUpperCase()}`));
    ok(unknown.status === 404, 'stock: no saved periods and not tracked -> 404', String(unknown.status));
    const seeded = { period: 'FY2024', kind: 'annual', periodEnd: '2024-12-31', fiscalLabel: 'FY2024', price: 12.5, capturedAt: '2025-01-02T00:00:00.000Z', revisedAt: null, scoredAt: null,
      raw: { TotalRevenue: 100 }, metrics: { roe: 12 }, scores: { roe: 4 }, methods: { roe: 'fixed' }, exchange: 'SET', ttl: Math.floor(Date.now() / 1000) + 3600 };
    await store.periods.put(SYM, 'FY2024', seeded);
    await store.periods.put(SYM, '2024-Q4', { ...seeded, period: '2024-Q4', kind: 'quarterly', periodEnd: '2024-12-31', raw: {} });
    await store.periods.put(SYM, 'FY2023', { ...seeded, period: 'FY2023', periodEnd: '2023-12-31', raw: { TotalRevenue: 90 } });
    const st = await call(adminCookie, 'GET', STOCK(SYM.toLowerCase()));
    ok(st.status === 200 && st.body?.symbol === SYM && st.body.market === 'US' && st.body.exchange === 'SET', `stock: a saved symbol -> 200 with symbol, market and exchange (got ${st.status} ${st.text.slice(0, 120)})`);
    ok(st.body?.periods?.length === 3 && st.body.periods.map((x) => x.periodEnd).join() === '2023-12-31,2024-12-31,2024-12-31', 'stock: periods sorted by periodEnd ascending');
    ok(st.body?.periods?.every((x) => ['period', 'kind', 'periodEnd', 'fiscalLabel', 'price', 'capturedAt', 'revisedAt', 'scoredAt', 'raw', 'metrics', 'scores', 'methods'].every((k) => k in x)), 'stock: each period has the documented fields');
    const q4 = st.body?.periods?.find((x) => x.period === '2024-Q4');
    ok(q4 && !('TotalRevenue' in q4.raw) && !JSON.stringify(q4.raw).includes('0'), 'stock: an unreported item is absent, never 0');
    ok(secretShapes(st.text, secretValues).length === 0, 'stock: no email or secret in the response', secretShapes(st.text, secretValues).join());
    // re-capture: the stub capture fails each stock without a network call, so the route answers 502 and frees the slot
    const origin = await call(adminCookie, 'POST', RECAP(SYM), { origin: 'https://evil.example' });
    ok(origin.status === 403, 're-capture: a wrong Origin -> 403', String(origin.status));
    const badRec = await call(adminCookie, 'POST', RECAP('bad!sym'));
    ok(badRec.status === 400, 're-capture: an invalid symbol -> 400', String(badRec.status));
    const rc = await call(adminCookie, 'POST', RECAP(SYM));
    ok(rc.status === 502 && /re-capture failed/i.test(rc.body?.error || ''), `re-capture: a failing stock -> 502 (got ${rc.status} ${rc.text.slice(0, 100)})`);
    const idle = (await call(adminCookie, 'GET', '/api/admin/jobs')).body;
    ok(idle?.capture?.running === false, 're-capture: the capture slot is free afterwards');
    const runs = await getKey('capture:runs');
    ok(Array.isArray(runs) && runs[0]?.symbol === SYM && runs[0]?.source === 'server' && Array.isArray(runs[0]?.results) && runs[0].results.length === 1, 're-capture: the Run_Record holds the symbol, source server and one result');
    // clean up the seeded periods
    const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
    const { DynamoDBDocumentClient, DeleteCommand } = require('@aws-sdk/lib-dynamodb');
    const doc = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'ap-southeast-7', endpoint, credentials: { accessKeyId: 'local', secretAccessKey: 'local' } }));
    for (const p of ['FY2024', '2024-Q4', 'FY2023']) await doc.send(new DeleteCommand({ TableName: store.tables.periods, Key: { symbol: SYM, period: p } })).catch(() => {});
  }
  // ---- Lambda parity: read routes work, start capture is 404 (needs the handler wired in task 4.4)
  {
    const { createHandler, __missing } = tryRequire('../lambda/handler.js');
    if (typeof createHandler !== 'function') ok(false, 'lambda handler loads', __missing || '');
    else {
      const handler = createHandler({ store, logger: quiet });
      const ev = (method, p) => ({ rawPath: p, requestContext: { http: { method } }, headers: { origin: BASE, host: `localhost:${PORT}` }, cookies: [`sd_session=${adminCookie}`] });
      const lr = await handler(ev('POST', RUN));
      ok(lr.statusCode === 404, 'Lambda: POST capture/run -> 404', String(lr.statusCode));
      for (const p of GET_ROUTES) {
        const x = await handler(ev('GET', p));
        ok(x.statusCode === 200, `Lambda: GET ${p} -> 200`, String(x.statusCode));
      }
      await setKey('capture:resume', marker);
      const lc = await handler(ev('POST', CLEAR));
      ok(lc.statusCode === 200 && (await getKey('capture:resume')) === null, 'Lambda: POST resume/clear -> 200 and clears the resume point', String(lc.statusCode));
    }
  }

  // ---- an unexpected error in an admin route -> 500 "Internal server error", logging only route and error name
  {
    const { createAuth, loadAuthConfig } = require('../lib/auth.js');
    const lines = [];
    const logger = { log: (...a) => lines.push(a.join(' ')), error: (...a) => lines.push(a.join(' ')), info() {} };
    const auth = createAuth({ store, config: loadAuthConfig(), logger, adminRoutes: { 'GET /api/admin/boom': () => { throw new Error('SECRET-DETAIL-123'); } } });
    const res = await auth.handle({ method: 'GET', path: '/api/admin/boom', headers: {}, cookies: { sd_session: adminCookie }, body: null });
    ok(res.status === 500 && res.body?.error === 'Internal server error', 'a thrown admin handler error -> 500 "Internal server error"', `${res.status} ${JSON.stringify(res.body)}`);
    ok(lines.some((l) => l.includes('/api/admin/boom')) && !lines.join('\n').includes('SECRET-DETAIL-123'), 'the 500 logs the route and error name only');
  }

  ok(!/sd_session=|@example\.com/.test(log), 'the server log holds no cookie or email');
} catch (e) {
  console.log(`FAIL unexpected error: ${e.stack || e.message}`);
  fail++;
} finally {
  if (server) server.kill();
  for (const k of KEYS) await store.put(k, saved[k] ?? null, 3600).catch(() => {});
  await cog.send(new C.AdminDeleteUserCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: ADMIN_EMAIL })).catch(() => {});
}
console.log(fail ? `\n${fail} FAILED` : '\nAll admin API checks passed');
process.exit(fail ? 1 : 0);
