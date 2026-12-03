// Tests for lambda/handler.js: status codes, headers, and the DynamoDB cache.
// Yahoo is replaced by in-file fixtures (offline). Needs DynamoDB Local (compose) and uses
// throwaway tables. Run: npm run test:handler
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createStore } = require('../lib/store.js');
const { createHandler } = require('../lambda/handler.js');

const endpoint = process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000';
const run = crypto.randomBytes(3).toString('hex');
const tables = { cache: `handler-test-${run}-cache`, snapshots: `handler-test-${run}-snapshots`, periods: `handler-test-${run}-periods` };
let fail = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fail++; };

// ---- Yahoo fixtures: axios-style fetchImpl; non-2xx throws with err.response.status ----
const calls = [];
const httpError = (status) => Object.assign(new Error(`Request failed with status code ${status}`), { response: { status } });
const chartFor = (symbol) => ({
  chart: { result: [{ meta: { symbol, currency: 'USD', longName: `${symbol} Inc.`, regularMarketPrice: 100 },
    timestamp: [1700000000, 1700086400], indicators: { quote: [{ close: [99, 100], volume: [10, 20] }] } }] }
});
const fetchImpl = async ({ url }) => {
  calls.push(url);
  const u = new URL(url);
  if (u.hostname === 'fc.yahoo.com') return { status: 404, headers: { 'set-cookie': ['A3=fixture; Path=/'] }, data: '' };
  if (u.pathname.endsWith('/getcrumb')) return { status: 200, headers: {}, data: 'fixture-crumb' };
  const chart = /\/v8\/finance\/chart\/([^/?]+)/.exec(u.pathname);
  if (chart) {
    const sym = decodeURIComponent(chart[1]);
    if (sym.startsWith('NOPE')) throw httpError(404);
    return { status: 200, headers: {}, data: chartFor(sym) };
  }
  if (u.pathname.includes('/quoteSummary/')) {
    return { status: 200, headers: {}, data: { quoteSummary: { result: [{ financialData: { financialCurrency: 'USD' }, assetProfile: {} }] } } };
  }
  if (u.pathname.includes('/timeseries/')) {
    return { status: 200, headers: {}, data: { timeseries: { result: [{
      meta: { type: ['annualTotalRevenue'] },
      annualTotalRevenue: [{ asOfDate: '2023-12-31', reportedValue: { raw: 1000 } }]
    }] } } };
  }
  throw httpError(404);
};
const yahooCalls = () => calls.length;

// Every request carries the stub session cookie unless a test says otherwise (payload v2 `cookies`).
const event = (rawPath, method = 'GET', extra = {}) => ({ rawPath, requestContext: { http: { method } }, cookies: ['sd_session=test-ok'], ...extra });
const quiet = { log() {}, error() {} };
const { createAuth } = require('../lib/auth.js');

// Stub sign-in module: the cookie value "test-ok" is a valid session. The real module is tested in
// test/auth-check.mjs against the AWS Emulator.
const stubAuth = {
  enabled: true,
  owns: (p) => p.startsWith('/api/auth/') || p.startsWith('/api/me') || p.startsWith('/api/admin'),
  handle: async (req) => ({ status: 200, body: { route: `${req.method} ${req.path}`, body: req.body }, cookies: ['sd_session=new; Path=/api; HttpOnly'] }),
  guard: async (req) => (req.cookies.sd_session === 'test-ok' ? null : { status: 401, body: { error: 'signin required' } })
};

const store = createStore({ endpoint, tables, logger: quiet });
const handler = createHandler({ store, fetchImpl, auth: stubAuth, logger: quiet });
const json = (r) => JSON.parse(r.body);

try {
  // ---- sign-in guard ----
  const g1 = await handler(event('/api/stock/AAPL/full', 'GET', { cookies: undefined }));
  ok(g1.statusCode === 401 && json(g1).error === 'signin required', `no session cookie -> 401 (got ${g1.statusCode})`);
  ok(yahooCalls() === 0, '  and Yahoo is not called');
  const g2 = await handler(event('/api/stock/AAPL/full', 'GET', { cookies: ['sd_session=forged'] }));
  ok(g2.statusCode === 401, `wrong session cookie -> 401 (got ${g2.statusCode})`);
  const g3 = await handler(event('/api/anything', 'GET', { cookies: undefined }));
  ok(g3.statusCode === 401, `unknown /api path without a session -> 401, not 404 (got ${g3.statusCode})`);
  const g4 = await handler(event('/api/stock/AAPL/full', 'GET', { cookies: undefined, headers: { Cookie: 'sd_session=test-ok' } }));
  ok(g4.statusCode === 200, `session in the Cookie header (no cookies array) is accepted (got ${g4.statusCode})`);
  const a1 = await handler(event('/api/auth/signin', 'POST', { cookies: undefined, body: JSON.stringify({ email: 'x@example.com' }) }));
  ok(a1.statusCode === 200 && json(a1).route === 'POST /api/auth/signin' && json(a1).body.email === 'x@example.com', '/api/auth/* goes to the auth module with the parsed JSON body');
  ok(Array.isArray(a1.cookies) && a1.cookies[0].startsWith('sd_session=new'), '  Set-Cookie values are returned in the v2 `cookies` field');
  const a2 = await handler(event('/api/auth/otp', 'POST', { body: Buffer.from('{"code":"12345678"}').toString('base64'), isBase64Encoded: true }));
  ok(json(a2).body?.code === '12345678', '  base64 request bodies are decoded');
  const a3 = await handler(event('/api/auth/signin', 'POST', { body: '{not json' }));
  ok(a3.statusCode === 400 && json(a3).error === 'Invalid request body', `malformed JSON body -> 400 (got ${a3.statusCode})`);
  const a4 = await handler(event('/api/auth/signin', 'POST', { body: JSON.stringify({ pad: 'x'.repeat(17000) }) }));
  ok(a4.statusCode === 400, `body over 16 KB -> 400 (got ${a4.statusCode})`);
  const off = createHandler({ store, fetchImpl, auth: createAuth({ store, config: null }), logger: quiet });
  for (const p of ['/api/stock/AAPL/full', '/api/auth/session', '/api/me']) {
    const r = await off(event(p));
    ok(r.statusCode === 503, `sign-in not configured: ${p} -> 503, fails closed (got ${r.statusCode})`);
  }

  // ---- stock routes with a valid session ----
  // 200
  const r1 = await handler(event('/api/stock/AAPL/full'));
  ok(r1.statusCode === 200, `GET /api/stock/AAPL/full -> 200 (got ${r1.statusCode})`);
  ok(json(r1).symbol === 'AAPL' && json(r1).timeseries?.TotalRevenue, '  body is the fixture-backed full payload');
  ok(yahooCalls() > 0, `  first call used the fixture fetch (${yahooCalls()} requests)`);

  // headers on success and on errors
  const hdr = (r) => r.headers['content-type'] === 'application/json' && r.headers['cache-control'] === 'no-store';
  ok(hdr(r1), 'JSON content-type + cache-control: no-store on 200');

  // second call is served from DynamoDB Local
  const before = yahooCalls();
  const r2 = await handler(event('/api/stock/AAPL/full'));
  ok(r2.statusCode === 200 && yahooCalls() === before, `second call makes no Yahoo requests (${yahooCalls() - before} new)`);
  ok(r2.body === r1.body, '  and returns the same body');
  const items = await store._rawItems('full2:AAPL');
  ok(items.length === 1 && items[0].ttl > Date.now() / 1000, '  cache item full2:AAPL exists in DynamoDB Local with a future ttl');

  // 400 invalid symbol
  const r400 = await handler(event('/api/stock/bad!sym/full'));
  ok(r400.statusCode === 400 && /Invalid symbol/.test(json(r400).error), `invalid symbol -> 400 (got ${r400.statusCode})`);
  ok(hdr(r400), '  JSON + no-store headers on 400');
  const rBadEnc = await handler(event('/api/stock/%E0%A4%A/full'));
  ok(rBadEnc.statusCode === 400, `malformed percent-encoding -> 400 (got ${rBadEnc.statusCode})`);

  // 404 symbol not found (Yahoo 404 for NOPE and NOPE.BK)
  const r404 = await handler(event('/api/stock/NOPE/full'));
  ok(r404.statusCode === 404 && /not found/i.test(json(r404).error), `unknown symbol -> 404 (got ${r404.statusCode})`);
  ok(hdr(r404), '  JSON + no-store headers on 404');

  // unknown route / wrong method / wrong path
  for (const [label, ev] of [
    ['unknown route', event('/api/stock/AAPL/bogus')],
    ['unknown path', event('/nope')],
    ['unknown /api path', event('/api/nope')],
    ['non-GET method', event('/api/stock/AAPL/full', 'POST')]
  ]) {
    const r = await handler(ev);
    ok(r.statusCode === 404 && json(r).error === 'Not found' && hdr(r), `${label} -> 404 Not found with JSON + no-store headers`);
  }

  // ---- history route (Requirements 11.x) ----
  const tenYearCalls = () => calls.filter((u) => /\/v8\/finance\/chart\/HIST/.test(u) && /range=10y/.test(u)).length;
  const h1 = await handler(event('/api/stock/HIST/history'));
  ok(h1.statusCode === 200 && hdr(h1), `GET /api/stock/HIST/history -> 200 with JSON + no-store (got ${h1.statusCode})`);
  const hb = json(h1);
  ok(hb.symbol === 'HIST' && Array.isArray(hb.periods) && hb.periods.length === 0 && hb.priceSeries.length === 2, '  body has symbol, empty periods and the price series');
  ok(hb.priceSeries[0].close === 99 && hb.priceSeries[0].volume === 10 && typeof hb.priceSeries[0].date === 'string', '  price rows carry date, close and volume');
  ok(typeof hb.note === 'string' && /first capture/.test(hb.note), '  note says history builds up from the first capture');
  ok(tenYearCalls() === 1, `  the chart request uses range=10y (${tenYearCalls()} request)`);
  const h2 = await handler(event('/api/stock/HIST/history'));
  ok(h2.statusCode === 200 && tenYearCalls() === 1 && h2.body === h1.body, '  second call is served from the cache: no new chart request, same body');
  const hItems = await store._rawItems('prices10y:HIST');
  ok(hItems.length === 1, '  series cached as one item under prices10y:HIST (no per-day rows)');

  const h400 = await handler(event('/api/stock/bad!sym/history'));
  ok(h400.statusCode === 400 && /Invalid symbol/.test(json(h400).error), `invalid symbol -> 400 (got ${h400.statusCode})`);
  const h404 = await handler(event('/api/stock/NOPE/history'));
  ok(h404.statusCode === 404 && /not found/i.test(json(h404).error), `unknown symbol, no saved periods -> 404 (got ${h404.statusCode})`);
  const h401 = await handler(event('/api/stock/HIST/history', 'GET', { cookies: undefined }));
  ok(h401.statusCode === 401, `no session -> 401 (got ${h401.statusCode})`);

  // saved periods: returned sorted with category scores, and kept even when Yahoo does not know the symbol
  const rec = (period, periodEnd, scores) => ({ period, kind: 'quarter', fiscalLabel: period, periodEnd, price: 10, raw: { TotalRevenue: 5 }, metrics: {}, scores, methods: {}, valueSource: {}, capturedAt: 1, revisedAt: null });
  await store.periods.put('NOPESAVED', '2025-Q2', rec('2025-Q2', '2025-06-30', {}));
  await store.periods.put('NOPESAVED', '2025-Q1', rec('2025-Q1', '2025-03-31', {}));
  const hs = await handler(event('/api/stock/NOPESAVED/history'));
  const hsb = json(hs);
  ok(hs.statusCode === 200 && hsb.periods.map((p) => p.period).join() === '2025-Q1,2025-Q2', `saved periods without Yahoo data -> 200, oldest first (got ${hs.statusCode})`);
  ok(hsb.priceSeries.length === 0 && Array.isArray(hsb.warnings) && hsb.periods[0].categoryScores && 'raw' in hsb.periods[0], '  empty price series with a warning; periods carry categoryScores and raw');
  const allPeriodItems = await store.periods.list('HIST');
  ok(allPeriodItems.length === 0, '  history read writes nothing to the Periods_Table');

  // Express and Lambda parity: server.js sends api.history(symbol) as-is; compare it with the Lambda reply
  const { createApi } = require('../lib/api.js');
  const api = createApi({ store, fetchImpl, logger: quiet });
  for (const sym of ['HIST', 'NOPE', 'NOPESAVED', 'bad!sym']) {
    const viaApi = await api.history(sym);
    const viaLambda = await handler(event(`/api/stock/${encodeURIComponent(sym)}/history`));
    ok(viaLambda.statusCode === viaApi.status && JSON.stringify(json(viaLambda)) === JSON.stringify(viaApi.body), `Express/Lambda parity for ${sym}: status ${viaApi.status} and same body`);
  }

  // ---- admin routes on Lambda (Requirements 5.8, 6.5, 15.6) ----
  // lib/admin.js with lambdaMode: read routes + resume/clear, no start route. Cookie "test-admin" = administrator,
  // "test-ok" = signed-in non-admin. The real createAuth (fake config, no network) answers the cases that
  // need no session (404 for the missing run route, 401 without a session).
  const { createAdminRoutes } = require('../lib/admin.js');
  const trackedRow = { symbol: 'AAA', source: 'watchlist (1 users)', lastCapture: null, fiscalYearCount: 0, quarterCount: 0, latestPeriod: null };
  const captureJob = { trackedList: async () => ({ symbols: [trackedRow] }), run: async () => { throw new Error('a capture must never start from Lambda'); } };
  const adminRoutes = createAdminRoutes({ store, logger: quiet, captureJob, auth: { enabled: false }, lambdaMode: true });
  ok(!('POST /api/admin/capture/run' in adminRoutes), 'lambdaMode route map has no POST /api/admin/capture/run');

  const SITE = 'https://site.test';
  const adminAuth = createAuth({ store, logger: quiet, adminRoutes,
    config: { siteOrigins: [SITE], issuer: 'https://idp.invalid/pool', clientId: 'c', clientSecret: 's', poolId: 'p', kmsKeyId: 'k', region: 'us-east-1', local: false },
    clients: { cognito: { send: async () => { throw new Error('unexpected Cognito call'); } }, kms: { send: async () => { throw new Error('unexpected KMS call'); } } } });
  const roleAuth = {
    enabled: true, owns: adminAuth.owns,
    // Same order as lib/auth.js handle(): origin check, unknown route 404, session 401, admin 403, then the route
    handle: async (req) => {
      const key = `${req.method} ${req.path.replace(/\/+$/, '') || '/'}`;
      if (req.method !== 'GET' && req.headers.origin !== SITE) return { status: 403, body: { error: 'Request blocked: wrong origin.' } };
      let route = adminRoutes[key];
      let params;
      for (const [k, h] of Object.entries(route ? {} : adminRoutes)) {
        if (!k.includes(':symbol')) continue;
        const [m, pth] = k.split(' ');
        const hit = key.match(new RegExp(`^${m} ${pth.replace(':symbol', '([^/]+)')}$`));
        if (hit) { route = h; params = { symbol: decodeURIComponent(hit[1]).toUpperCase() }; break; }
      }
      if (!route) return { status: 404, body: { error: 'Not found' } };
      const c = req.cookies.sd_session;
      if (c !== 'test-ok' && c !== 'test-admin') return { status: 401, body: { error: 'signin required' } };
      if (c !== 'test-admin') return { status: 403, body: { error: 'Administrators only.' } };
      return route(params ? { ...req, params } : req, { email: 'admin@example.com', isAdmin: true });
    },
    guard: stubAuth.guard
  };
  const hAdmin = createHandler({ store, fetchImpl, auth: roleAuth, logger: quiet });
  const hReal = createHandler({ store, fetchImpl, auth: adminAuth, logger: quiet });
  const adm = (p, method = 'GET', cookie = 'test-admin') => event(p, method, { cookies: cookie ? [`sd_session=${cookie}`] : undefined, headers: { origin: SITE } });
  const READ = ['/api/admin/capture', '/api/admin/capture/log', '/api/admin/jobs', '/api/admin/tracked', '/api/admin/stocks/AAA'];
  const CLEAR = '/api/admin/capture/resume/clear';

  for (const p of READ) {
    const r = await hAdmin(adm(p));
    ok(r.statusCode === 200 && hdr(r), `admin session: GET ${p} -> 200 through Lambda (got ${r.statusCode})`);
  }
  ok(json(await hAdmin(adm('/api/admin/jobs'))).capture?.running === false, '  jobs reports the capture idle');
  const tr = json(await hAdmin(adm('/api/admin/tracked')));
  ok(tr.total === 1 && tr.symbols[0].symbol === 'AAA' && !/@/.test(JSON.stringify(tr)), '  tracked list carries the symbols and no email');
  await store.put('capture:resume', { symbol: 'KEEP' });
  const clr = await hAdmin(adm(CLEAR, 'POST'));
  ok(clr.statusCode === 200 && (await store.get('capture:resume', Number.MAX_SAFE_INTEGER)) === null, `admin session: POST resume/clear -> 200 and the resume point is cleared (got ${clr.statusCode})`);

  const run = await hAdmin(adm('/api/admin/capture/run', 'POST'));
  ok(run.statusCode === 404 && json(run).error === 'Not found', `POST /api/admin/capture/run -> 404 on Lambda (got ${run.statusCode})`);
  const runReal = await hReal(adm('/api/admin/capture/run', 'POST', null));
  ok(runReal.statusCode === 404, `  also 404 through the real auth module, even without a session (got ${runReal.statusCode})`);
  ok((await store.get('capture:progress', Number.MAX_SAFE_INTEGER)) == null, '  and no capture was started');

  await store.put('capture:resume', { symbol: 'KEEP' });
  for (const [p, m] of [...READ.map((x) => [x, 'GET']), [CLEAR, 'POST']]) {
    const r = await hAdmin(adm(p, m, 'test-ok'));
    ok(r.statusCode === 403 && json(r).error === 'Administrators only.', `non-admin session: ${m} ${p} -> 403 (got ${r.statusCode})`);
  }
  ok((await store.get('capture:resume', Number.MAX_SAFE_INTEGER))?.symbol === 'KEEP', '  403 leaves the resume point unchanged');
  for (const [p, m] of [...READ.map((x) => [x, 'GET']), [CLEAR, 'POST']]) {
    const r = await hAdmin(adm(p, m, null));
    ok(r.statusCode === 401, `no session: ${m} ${p} -> 401 (got ${r.statusCode})`);
    const rr = await hReal(adm(p, m, null));
    ok(rr.statusCode === 401, `  real auth module: ${m} ${p} -> 401 (got ${rr.statusCode})`);
  }
  const wrongOrigin = await hReal(event(CLEAR, 'POST', { cookies: undefined, headers: { origin: 'https://evil.example' } }));
  ok(wrongOrigin.statusCode === 403, `wrong Origin on resume/clear -> 403 before any action (got ${wrongOrigin.statusCode})`);
  // ---- log, stock and re-capture routes on Lambda (Requirements 20.6, 22.14, 23.14, 25.8)
  const LOGR = '/api/admin/capture/log';
  const lg = json(await hAdmin(adm(LOGR)));
  ok(Array.isArray(lg.events), 'admin session: GET capture/log answers { events } through Lambda');
  const stk = await hAdmin(adm('/api/admin/stocks/aaa'));
  const sb = json(stk);
  ok(stk.statusCode === 200 && sb.symbol === 'AAA' && sb.tracked?.source === 'watchlist (1 users)' && Array.isArray(sb.periods) && !/@/.test(JSON.stringify(sb)), `admin session: GET stocks/:symbol -> 200 for a tracked symbol (got ${stk.statusCode})`);
  const unk = await hAdmin(adm('/api/admin/stocks/ZZZ'));
  ok(unk.statusCode === 404, `admin session: an unknown, untracked symbol -> 404 (got ${unk.statusCode})`);
  const recap = await hAdmin(adm('/api/admin/stocks/AAA/capture', 'POST'));
  ok(recap.statusCode === 404 && json(recap).error === 'Not found', `POST stocks/:symbol/capture -> 404 on Lambda (got ${recap.statusCode})`);
  const recReal = await hReal(adm('/api/admin/stocks/AAA/capture', 'POST', null));
  ok(recReal.statusCode === 404, `  also 404 through the real auth module, even without a session (got ${recReal.statusCode})`);
  const stockUser = await hAdmin(adm('/api/admin/stocks/AAA', 'GET', 'test-ok'));
  ok(stockUser.statusCode === 403, `non-admin session: GET stocks/:symbol -> 403 (got ${stockUser.statusCode})`);
  const stockReal = await hReal(adm('/api/admin/stocks/AAA', 'GET', null));
  ok(stockReal.statusCode === 401, `no session: GET stocks/:symbol -> 401 through the real auth module (got ${stockReal.statusCode})`);
  const badReal = await hReal(adm('/api/admin/stocks/bad!sym', 'GET', null));
  ok(badReal.statusCode === 400, `an invalid symbol -> 400 before the session check (got ${badReal.statusCode})`);
  await store.put('capture:resume', null);
} catch (e) {
  ok(false, `unexpected error: ${e.message}`);
} finally {
  await store._dropTables();
}

console.log(fail ? `\n${fail} FAILED` : '\nAll handler checks passed');
process.exit(fail ? 1 : 0);
