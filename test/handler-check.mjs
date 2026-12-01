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
} catch (e) {
  ok(false, `unexpected error: ${e.message}`);
} finally {
  await store._dropTables();
}

console.log(fail ? `\n${fail} FAILED` : '\nAll handler checks passed');
process.exit(fail ? 1 : 0);
