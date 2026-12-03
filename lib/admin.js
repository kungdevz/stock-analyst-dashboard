'use strict';
// Admin_API routes (everything under /api/admin/* except the user routes that live in lib/auth.js).
//   const routes = createAdminRoutes({ store, logger, jobs, captureJob, auth, lambdaMode });
// routes is a map 'METHOD /path' -> async (req, s) => ({ status, body }); pass it to createAuth({ adminRoutes }),
// which supplies the 401/403/Origin checks and the 500 fallback. No handler returns a secret or an email address.
// lambdaMode omits POST /api/admin/capture/run (a capture is never started from Lambda).

const crypto = require('node:crypto');
const { createJobRegistry } = require('./jobs');
const { RUNS_KEY, PROGRESS_KEY, RESUME_KEY, LAST_RUN_KEY, HEARTBEAT_STALE_MS } = require('./capture');

const { marketOf } = require('./market');
const { validSymbol } = require('./api');
const LOG_KEY = 'capture:log';
const RECAPTURE_DEADLINE_MS = 60000;
// Step_Record fields of capture:progress, passed through to the Jobs section (null when the record has none).
const STEP_FIELDS = ['step', 'stepStartedAt', 'market', 'exchange', 'periodIndex', 'periodTotal', 'periodName', 'okCount', 'failedCount', 'writtenCount', 'budgetLeftMs', 'heartbeatAt'];
const SECTIONS = ['raw', 'metrics', 'scores'];
const HEALTH_TIMEOUT_MS = 3000;
const FOREVER_MS = Number.MAX_SAFE_INTEGER;
const CAPTURE_BUDGET_MS = 240000;

const ok = (body) => ({ status: 200, body });
const fail = (status, error, extra) => ({ status, body: { error, ...(extra || {}) } });
const errName = (e) => (e && typeof e.name === 'string' && e.name) || 'Error';

// Run fn with a deadline. Rejects with an Error named 'timeout' when it does not answer in time.
function withTimeout(fn, ms = HEALTH_TIMEOUT_MS) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { name: 'timeout' })), ms);
  });
  return Promise.race([Promise.resolve().then(fn), deadline]).finally(() => clearTimeout(timer));
}

// { status: 'ok'|'failed', ms, error? } for one dependency check; never throws.
async function timed(fn) {
  const t0 = Date.now();
  try {
    await withTimeout(fn);
    return { status: 'ok', ms: Date.now() - t0 };
  } catch (e) {
    return { status: 'failed', ms: Date.now() - t0, error: errName(e) };
  }
}

// What changed in one stock's saved periods between two reads (Requirement 23.10). A Change_Entry is one differing
// item of one period: { period, section: 'raw'|'metrics'|'scores', item, change, before, after }. A period that was not
// saved before gives 'added' entries; a changed reported value is 'revised'; a changed metric or score is 're-scored'.
function diffPeriods(beforeList, afterList) {
  const before = new Map((beforeList || []).map((r) => [r.period, r]));
  const changes = [];
  const counts = { added: 0, revised: 0, rescored: 0, unchanged: 0 };
  for (const a of afterList || []) {
    const b = before.get(a.period);
    let revised = false;
    let rescored = false;
    for (const section of SECTIONS) {
      const x = (b && b[section]) || {};
      const y = a[section] || {};
      for (const item of new Set([...Object.keys(x), ...Object.keys(y)])) {
        if (JSON.stringify(x[item]) === JSON.stringify(y[item])) continue;
        const change = !b ? 'added' : section === 'raw' ? 'revised' : 're-scored';
        if (b) { if (section === 'raw') revised = true; else rescored = true; }
        changes.push({ period: a.period, section, item, change, before: x[item] ?? null, after: y[item] ?? null });
      }
    }
    if (!b) counts.added++;
    else if (revised) counts.revised++;
    else if (rescored) counts.rescored++;
    else counts.unchanged++;
  }
  return { changes, ...counts };
}
function createAdminRoutes({ store, logger = console, jobs, captureJob, auth, lambdaMode = false, recaptureDeadlineMs = RECAPTURE_DEADLINE_MS } = {}) {
  if (!store) throw new Error('createAdminRoutes: store is required');
  jobs = jobs || createJobRegistry();
  const startedAtIso = new Date().toISOString();
  const logErr = (what, e) => logger.error(`admin: ${what} failed: ${errName(e)}`);

  // ---- health helpers -------------------------------------------------------------------

  let ddb = null;
  const dynamo = () => {
    if (!ddb) {
      const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
      const endpoint = process.env.DYNAMODB_ENDPOINT;
      ddb = new DynamoDBClient({
        region: process.env.AWS_REGION || 'ap-southeast-7',
        ...(endpoint ? { endpoint, credentials: { accessKeyId: 'local', secretAccessKey: 'local' } } : {}),
        maxAttempts: 1
      });
    }
    return ddb;
  };

  function dynamoAddress() {
    const endpoint = process.env.DYNAMODB_ENDPOINT;
    if (!endpoint) return { host: 'AWS', local: false };
    try {
      const u = new URL(endpoint);
      return { host: u.hostname, port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80), local: Boolean(store.local) };
    } catch {
      return { host: 'unknown', local: Boolean(store.local) };
    }
  }

  let cognitoClient = null;
  let cognitoPool = null;
  async function pingCognito() {
    if (!auth || auth.enabled === false) throw Object.assign(new Error('not configured'), { name: 'not configured' });
    if (typeof auth.pingCognito === 'function') return auth.pingCognito();
    if (!cognitoClient) {
      const { loadAuthConfig } = require('./auth');
      const config = loadAuthConfig();
      if (!config) throw Object.assign(new Error('not configured'), { name: 'not configured' });
      const C = require('@aws-sdk/client-cognito-identity-provider');
      if (config.local) {
        const { agent, ca, ...sdk } = require('./aws-local').localAwsConfig({ region: config.region });
        cognitoClient = new C.CognitoIdentityProviderClient(sdk);
      } else {
        cognitoClient = new C.CognitoIdentityProviderClient({ region: config.region, ...(config.endpoint ? { endpoint: config.endpoint } : {}) });
      }
      cognitoPool = config.poolId;
    }
    const { DescribeUserPoolCommand } = require('@aws-sdk/client-cognito-identity-provider');
    await cognitoClient.send(new DescribeUserPoolCommand({ UserPoolId: cognitoPool }));
  }

  // An uncached, small Yahoo request: the point is live reachability.
  async function pingYahoo() {
    const axios = require('axios');
    await axios.get('https://query1.finance.yahoo.com/v8/finance/chart/AAPL?range=1d&interval=1d', {
      timeout: HEALTH_TIMEOUT_MS, headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }
    });
  }

  async function tableCount(name) {
    try {
      const { DescribeTableCommand } = require('@aws-sdk/client-dynamodb');
      const r = await withTimeout(() => dynamo().send(new DescribeTableCommand({ TableName: name })));
      const n = r?.Table?.ItemCount;
      return { name, itemCount: Number.isInteger(n) ? n : 0, error: null };
    } catch (e) {
      return { name, itemCount: null, error: errName(e) };
    }
  }

  // ---- status record helpers ------------------------------------------------------------

  const readKey = (key) => store.get(key, FOREVER_MS);
  const isFresh = (rec) => Boolean(rec) && Number.isFinite(rec.heartbeatAt) && Date.now() - rec.heartbeatAt <= HEARTBEAT_STALE_MS;
  const progressOf = (rec) => ({
    index: rec.index ?? null, total: rec.total ?? null, symbol: rec.symbol ?? null,
    ...Object.fromEntries(STEP_FIELDS.map((k) => [k, rec[k] ?? null]))
  });

  // ---- routes ---------------------------------------------------------------------------

  async function system() {
    const [dynamodb, cognito, yahoo, tables] = await Promise.all([
      timed(() => store.ping()),
      timed(pingCognito),
      timed(pingYahoo),
      Promise.all(Object.values(store.tables || {}).filter(Boolean).map(tableCount))
    ]);
    let catalogVersion = 'unknown';
    try { catalogVersion = require('./backtest/index.js').CATALOG_VERSION || 'unknown'; } catch (e) { logErr('catalog version', e); }
    return ok({
      health: { dynamodb: { ...dynamodb, ...dynamoAddress() }, cognito, yahoo },
      tables,
      catalogVersion: String(catalogVersion),
      runtime: lambdaMode ? 'lambda' : 'server', // the Admin page hides actions the Lambda cannot serve (re-capture)
      serverStartedAt: startedAtIso,
      nodeVersion: process.version
    });
  }

  async function capture() {
    const body = { lastRun: null, resume: null, progress: null, runs: [], periods: [] };
    let cacheFailed = false;
    try {
      const [lastRun, resume, progress, runs] = await Promise.all([LAST_RUN_KEY, RESUME_KEY, PROGRESS_KEY, RUNS_KEY].map(readKey));
      body.lastRun = lastRun || null;
      body.resume = resume || null;
      body.progress = progress || null;
      body.runs = Array.isArray(runs) ? runs.slice(0, 20) : [];
    } catch (e) {
      logErr('capture records read', e);
      cacheFailed = true;
    }
    let periodsFailed = false;
    try {
      const t = await captureJob.trackedList({ withSources: true });
      body.periods = t.symbols.map((r) => ({ symbol: r.symbol, market: r.market ?? marketOf(r.symbol), fiscalYearCount: r.fiscalYearCount, quarterCount: r.quarterCount, latestPeriod: r.latestPeriod }));
    } catch (e) {
      logErr('saved periods read', e);
      periodsFailed = true;
    }
    if (cacheFailed) return fail(502, 'The capture records are unavailable right now.', { ...body, ...(periodsFailed ? { periods: [] } : {}) });
    if (periodsFailed) return fail(502, 'The saved periods are unavailable right now.', body);
    return ok(body);
  }

  async function startCapture(req, s) {
    if (jobs.isRunning('capture')) return fail(409, 'A capture is already running');
    let rec;
    try { rec = await readKey(PROGRESS_KEY); } catch (e) { logErr('progress read', e); return fail(502, 'The capture status is unavailable right now.'); }
    if (isFresh(rec)) return fail(409, 'A capture is already running');
    const runId = crypto.randomUUID();
    if (!jobs.start('capture', { source: 'server', startedBy: s.email, runId, progress: {} })) return fail(409, 'A capture is already running');
    const onProgress = (index, symbol) => jobs.update('capture', { index, symbol });
    Promise.resolve()
      .then(() => captureJob.run({ source: 'server', startedBy: s.email, onProgress, timeBudgetMs: CAPTURE_BUDGET_MS }))
      .catch((e) => logErr('capture run', e))
      .finally(() => jobs.finish('capture'));
    return { status: 202, body: { runId } };
  }

  async function clearResume() {
    if (jobs.isRunning('capture')) return fail(409, 'A capture is running; the resume point cannot be cleared now');
    let rec;
    try { rec = await readKey(PROGRESS_KEY); } catch (e) { logErr('progress read', e); return fail(502, 'The capture status is unavailable right now.'); }
    if (isFresh(rec)) return fail(409, 'A capture is running; the resume point cannot be cleared now');
    try { await store.put(RESUME_KEY, null); } catch (e) { logErr('resume clear', e); return fail(502, 'The resume point could not be cleared.'); }
    return ok({ ok: true });
  }

  async function jobsStatus() {
    let rec = null;
    try { rec = await readKey(PROGRESS_KEY); } catch (e) { logErr('progress read', e); if (!jobs.isRunning('capture')) return fail(502, 'The capture status is unavailable right now.'); }
    const mine = jobs.snapshot('capture');
    let capture;
    if (mine) {
      const p = mine.progress || {};
      const persisted = rec && isFresh(rec) ? progressOf(rec) : null;
      capture = {
        running: true, stale: false, startedAt: mine.startedAt, source: mine.source || 'server',
        progress: { index: persisted?.index ?? p.index ?? null, total: persisted?.total ?? p.total ?? null, symbol: persisted?.symbol ?? p.symbol ?? null }
      };
    } else if (rec && isFresh(rec)) {
      capture = { running: true, stale: false, startedAt: rec.startedAt ?? null, source: rec.source ?? null, progress: progressOf(rec) };
    } else if (rec) {
      capture = { running: false, stale: true, startedAt: rec.startedAt ?? null, source: rec.source ?? null, progress: progressOf(rec) };
    } else {
      capture = { running: false, stale: false, startedAt: null, source: null, progress: null };
    }
    const bt = jobs.snapshot('backtest');
    const backtest = bt ? { running: true, startedAt: bt.startedAt } : { running: false, startedAt: null };
    return ok({ capture, backtest });
  }

  async function tracked() {
    let t;
    try { t = await captureJob.trackedList({ withSources: true }); } catch (e) { logErr('tracked list', e); return fail(502, 'The tracked list is unavailable right now.'); }
    // Only these fields leave the server: no watchlist owner, no user id, no email (Requirements 7.4, 13.2).
    const symbols = t.symbols.map((r) => ({
      symbol: r.symbol, market: r.market ?? marketOf(r.symbol), exchange: r.exchange ?? null,
      source: r.source || 'watchlist (0 users)', fiscalYearCount: r.fiscalYearCount ?? 0, quarterCount: r.quarterCount ?? 0,
      latestPeriod: r.latestPeriod ?? null, lastCapture: r.lastCapture ?? null, lastResult: r.lastResult ?? null
    }));
    return ok({ symbols, total: symbols.length });
  }
  // The newest 200 activity events of the current or last capture, newest first (Requirement 20.6).
  async function captureLog() {
    let events;
    try { events = await readKey(LOG_KEY); } catch (e) { logErr('activity log read', e); return fail(502, 'The activity log is unavailable right now.'); }
    return ok({ events: Array.isArray(events) ? events.slice(0, 200) : [] });
  }
  // Everything saved for one stock (Requirement 22.14). A pure read, so it is served from Lambda too.
  async function stock(req) {
    const symbol = String(req.params?.symbol || '').toUpperCase();
    if (!validSymbol(symbol)) return fail(400, 'Invalid symbol');
    let records;
    try { records = await store.periods.list(symbol); } catch (e) { logErr('stock periods read', e); return fail(502, 'The saved periods are unavailable right now.'); }
    records = [...(records || [])].sort((a, b) => String(a.periodEnd).localeCompare(String(b.periodEnd)) || String(a.period).localeCompare(String(b.period)));
    let row = null;
    try {
      const t = await captureJob.trackedList({ withSources: true });
      row = t.symbols.find((r) => r.symbol === symbol) || null;
    } catch (e) {
      logErr('tracked list', e);
      if (!records.length) return fail(502, 'The tracked list is unavailable right now.');
    }
    if (!records.length && !row) return fail(404, 'Unknown symbol');
    const withExchange = [...records].reverse().find((r) => typeof r.exchange === 'string' && r.exchange);
    const withCurrency = records.find((r) => typeof r.currency === 'string' && r.currency);
    return ok({
      symbol, market: marketOf(symbol), exchange: withExchange?.exchange ?? row?.exchange ?? null, currency: withCurrency?.currency ?? null,
      tracked: row ? { source: row.source || null } : null,
      periods: records.map((r) => ({
        period: r.period, kind: r.kind, periodEnd: r.periodEnd, fiscalLabel: r.fiscalLabel ?? null, price: r.price ?? null,
        capturedAt: r.capturedAt ?? null, revisedAt: r.revisedAt ?? null, scoredAt: r.scoredAt ?? null,
        raw: r.raw || {}, metrics: r.metrics || {}, scores: r.scores || {}, methods: r.methods || {}
      }))
    });
  }
  // Re-capture one stock (Requirement 23): shares the capture slot, runs without a time budget under a 60 second deadline.
  async function recapture(req, s) {
    const symbol = String(req.params?.symbol || '').toUpperCase();
    if (!validSymbol(symbol)) return fail(400, 'Invalid symbol');
    if (jobs.isRunning('capture')) return fail(409, 'A capture is already running');
    let rec;
    try { rec = await readKey(PROGRESS_KEY); } catch (e) { logErr('progress read', e); return fail(502, 'The capture status is unavailable right now.'); }
    if (isFresh(rec)) return fail(409, 'A capture is already running');
    if (!jobs.start('capture', { source: 'server', startedBy: s.email, symbol, progress: {} })) return fail(409, 'A capture is already running');
    const t0 = Date.now();
    const onProgress = (index, sym, info) => jobs.update('capture', { index, symbol: sym, total: info?.total });
    // Runs to the end even when the response has already gone out with 504; the slot is freed only then.
    const work = (async () => {
      const before = await store.periods.list(symbol);
      const result = await captureJob.run({ source: 'server', startedBy: s.email, symbols: [symbol], timeBudgetMs: Infinity, onProgress });
      const after = await store.periods.list(symbol);
      return { result, before, after };
    })().finally(() => jobs.finish('capture'));
    work.catch((e) => logErr('re-capture run', e));
    let out;
    try {
      out = await withTimeout(() => work, recaptureDeadlineMs);
    } catch (e) {
      if (e && e.name === 'timeout') return fail(504, 'Re-capture timed out');
      logErr('re-capture', e);
      return fail(502, 'Re-capture failed');
    }
    const mine = (out.result?.results || [])[0];
    if (mine?.status === 'failed' || (out.result?.failed || 0) > 0) return fail(502, 'Re-capture failed', { note: String(mine?.note || '').slice(0, 200) });
    const { changes, added, revised, rescored, unchanged } = diffPeriods(out.before, out.after);
    return ok({ ms: Date.now() - t0, added, revised, rescored, unchanged, changes });
  }
  const routes = {
    'GET /api/admin/system': system,
    'GET /api/admin/capture': capture,
    'GET /api/admin/capture/log': captureLog,
    'POST /api/admin/capture/resume/clear': clearResume,
    'GET /api/admin/jobs': jobsStatus,
    'GET /api/admin/tracked': tracked,
    'GET /api/admin/stocks/:symbol': stock
  };
  if (!lambdaMode) {
    routes['POST /api/admin/capture/run'] = startCapture;
    routes['POST /api/admin/stocks/:symbol/capture'] = recapture;
  }
  return routes;
}

module.exports = { createAdminRoutes };
