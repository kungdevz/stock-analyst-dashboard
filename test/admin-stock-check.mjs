// Saved-data route for one stock: GET /api/admin/stocks/:symbol (admin-console task 16.1; Requirement 22.9, 22.14-22.17; Property 27).
// Offline: the route handler is called directly with a fake store and a fake capture job. Guards (401/403/400 from createAuth)
// are covered by test/auth-routes-check.mjs and test/admin-api-check.mjs.
import { createRequire } from 'node:module';
import fc from 'fast-check';
const require = createRequire(import.meta.url);
let fail = 0;
const ok = (c, m, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}${d && !c ? ' - ' + d : ''}`); if (!c) fail++; };
const quiet = { log() {}, error() {}, warn() {}, info() {} };
const { createAdminRoutes } = require('../lib/admin.js');
const KEY = 'GET /api/admin/stocks/:symbol';
const ADMIN = { email: 'admin@example.com', isAdmin: true };
const makeRoutes = ({ records = {}, tracked = [], listFails = false, lambdaMode = false } = {}) => {
  const store = {
    local: true, tables: {}, ping: async () => {},
    get: async () => null, put: async () => {},
    periods: { list: async (s) => { if (listFails) throw new Error('boom'); return [...(records[s] || [])]; } }
  };
  const captureJob = { trackedList: async () => ({ symbols: tracked, total: tracked.length }), run: async () => ({}) };
  return createAdminRoutes({ store, logger: quiet, captureJob, lambdaMode });
};
const call = (routes, symbol) => routes[KEY]({ params: { symbol }, headers: {}, cookies: {} }, ADMIN);
const rec = (period, kind, periodEnd, extra = {}) => ({
  period, kind, periodEnd, fiscalLabel: `FL ${period}`, price: 10, capturedAt: '2025-01-01T00:00:00.000Z', revisedAt: null, scoredAt: null,
  raw: { TotalRevenue: 100 }, metrics: { roe: 12 }, scores: { roe: 4 }, methods: { roe: 'fixed' }, ttl: 99, symbol: 'X', ...extra
});

// ---- shape, order, exchange
{
  const routes = makeRoutes({
    records: { 'KBANK.BK': [rec('FY2025', 'annual', '2025-12-31', { exchange: 'SET', currency: 'THB' }), rec('2024-Q4', 'quarterly', '2024-12-31'), rec('FY2024', 'annual', '2024-12-31')] },
    tracked: [{ symbol: 'KBANK.BK', source: 'watchlist (2 users)', email: 'leak@example.com', userIds: ['u1'] }]
  });
  ok(typeof routes[KEY] === 'function', 'the stock route is registered (GET /api/admin/stocks/:symbol)');
  const r = await call(routes, 'KBANK.BK');
  ok(r.status === 200, `status 200 (got ${r.status})`);
  const b = r.body || {};
  ok(JSON.stringify(Object.keys(b).sort()) === JSON.stringify(['currency', 'exchange', 'market', 'periods', 'symbol', 'tracked']), `body keys are symbol, market, exchange, currency, tracked, periods (got ${Object.keys(b).join()})`);
  ok(b.symbol === 'KBANK.BK' && b.market === 'TH', 'symbol and market');
  ok(b.tracked && b.tracked.source === 'watchlist (2 users)' && Object.keys(b.tracked).join() === 'source', 'tracked holds only the source label');
  ok(Array.isArray(b.periods) && b.periods.map((p) => p.periodEnd).join() === '2024-12-31,2024-12-31,2025-12-31', 'periods are sorted by periodEnd ascending');
  const keys = ['period', 'kind', 'periodEnd', 'fiscalLabel', 'price', 'capturedAt', 'revisedAt', 'scoredAt', 'raw', 'metrics', 'scores', 'methods'];
  ok(b.periods.every((p) => JSON.stringify(Object.keys(p)) === JSON.stringify(keys)), 'each period holds exactly the documented fields');
  ok(!JSON.stringify(b).includes('@') && !JSON.stringify(b).includes('u1'), 'no email address or user id in the response');
  ok(b.exchange === 'SET' || b.exchange === null, 'exchange is a string or null');
}
// ---- 404 / 200 / 400 / 502
{
  const none = makeRoutes({ records: {}, tracked: [{ symbol: 'AAA', source: 'peer of BBB' }] });
  const unknown = await call(none, 'ZZZ');
  ok(unknown.status === 404, `a symbol with no periods that is not tracked gets 404 (got ${unknown.status})`);
  const trackedOnly = await call(none, 'AAA');
  ok(trackedOnly.status === 200 && trackedOnly.body.periods.length === 0 && trackedOnly.body.tracked?.source === 'peer of BBB', 'a tracked symbol with no periods gets 200, an empty list and its source');
  const savedOnly = await call(makeRoutes({ records: { OLD: [rec('FY2020', 'annual', '2020-12-31')] }, tracked: [] }), 'OLD');
  ok(savedOnly.status === 200 && savedOnly.body.tracked === null && savedOnly.body.periods.length === 1, 'saved periods for an untracked symbol give 200 and tracked: null');
  for (const bad of ['bad!sym', 'A'.repeat(16), '', 'a b']) {
    const r = await call(none, bad);
    ok(r.status === 400, `an invalid symbol ${JSON.stringify(bad)} gets 400 (got ${r.status})`);
  }
  const broken = await call(makeRoutes({ listFails: true, tracked: [] }), 'AAA');
  ok(broken.status === 502 && !JSON.stringify(broken.body).includes('boom'), 'a store failure gives 502 with a plain message');
  const lam = makeRoutes({ lambdaMode: true, records: { AAA: [rec('FY2025', 'annual', '2025-12-31')] } });
  ok(typeof lam[KEY] === 'function' && (await call(lam, 'AAA')).status === 200, 'the stock route is also served in Lambda mode');
}
// ---- Property 27: no identity or secret data; missing values are omitted or null, never 0
{
  const STATEMENT = ['TotalRevenue', 'NetIncome', 'TotalAssets', 'FreeCashFlow', 'OperatingCashFlow', 'BasicEPS'];
  const maybe = fc.option(fc.double({ min: -1e9, max: 1e9, noNaN: true }), { nil: undefined });
  const recArb = fc.record({ n: fc.integer({ min: 1, max: 6 }), rows: fc.array(fc.record({ vals: fc.tuple(...STATEMENT.map(() => maybe)), kind: fc.constantFrom('annual', 'quarterly') }), { minLength: 1, maxLength: 6 }) });
  const prop = fc.asyncProperty(recArb, fc.stringMatching(/^[a-z ]{0,12}$/), async ({ rows }, label) => {
    const records = rows.map((row, i) => {
      const raw = {};
      STATEMENT.forEach((k, j) => { if (row.vals[j] !== undefined) raw[k] = row.vals[j]; });
      return rec(`P${i}`, row.kind, `20${String(10 + i).padStart(2, '0')}-12-31`, { raw, fiscalLabel: label });
    });
    const routes = makeRoutes({ records: { AAA: records }, tracked: [{ symbol: 'AAA', source: 'watchlist (1 user)', email: 'who@example.com' }] });
    const r = await call(routes, 'AAA');
    if (r.status !== 200) return false;
    const text = JSON.stringify(r.body);
    if (/@|eyJ|bearer|password|secret|cookie|token/i.test(text)) return false;
    return r.body.periods.every((p, i) => {
      const src = records[i].raw;
      return STATEMENT.every((k) => (k in src ? p.raw[k] === src[k] : (!(k in p.raw) || p.raw[k] === null)))
        && Object.keys(p.raw).every((k) => k in src);
    });
  });
  try { await fc.assert(prop, { numRuns: 100 }); ok(true, 'Property 27: no identity or secret data, and missing items are omitted or null, never 0'); }
  catch (e) { ok(false, `Property 27 failed: ${String(e.message).split('\n')[0]}`); }
}
// ---- the browser's statement item list equals the capture's (src/statement-items.js and lib/api.js TS_TYPES)
{
  const { TS_TYPES } = require('../lib/api.js');
  const { STATEMENT_ITEMS, itemLabel } = await import('../src/statement-items.js');
  ok(JSON.stringify(STATEMENT_ITEMS) === JSON.stringify(TS_TYPES), 'src/statement-items.js lists the same items, in the same order, as the capture (lib/api.js TS_TYPES)');
  ok(itemLabel('TotalRevenue') === 'Total revenue' && itemLabel('BasicEPS') === 'Basic EPS' && itemLabel('EBITDA') === 'EBITDA', 'item labels read as words');
}
console.log(fail ? `\n${fail} check(s) FAILED` : '\nAll admin stock checks passed');
process.exit(fail ? 1 : 0);
