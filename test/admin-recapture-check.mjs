// Re-capture one stock: POST /api/admin/stocks/:symbol/capture (admin-console task 16.2; Requirements 5.2, 5.3, 6.3, 23.3-23.6, 23.10,
// 23.14, 23.15; Properties 28 and 29). Offline: handlers are called directly with a fake store and a fake capture job whose `run`
// rewrites the saved periods, so the reported changes can be compared with an independently computed diff.
import { createRequire } from 'node:module';
import fc from 'fast-check';
const require = createRequire(import.meta.url);
let fail = 0;
const ok = (c, m, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}${d && !c ? ' - ' + d : ''}`); if (!c) fail++; };
const quiet = { log() {}, error() {}, warn() {}, info() {} };
const { createAdminRoutes } = require('../lib/admin.js');
const { createJobRegistry } = require('../lib/jobs.js');
const KEY = 'POST /api/admin/stocks/:symbol/capture';
const ADMIN = { email: 'admin@example.com', isAdmin: true };
const PROGRESS = 'capture:progress';
const RESUME = 'capture:resume';

// Fake store: blobs plus a periods map keyed by symbol -> { period -> record }.
const makeStore = (initial = {}) => {
  const blobs = new Map();
  const periods = new Map(Object.entries(initial).map(([s, recs]) => [s, new Map(recs.map((r) => [r.period, structuredClone(r)]))]));
  return {
    local: true, tables: {}, ping: async () => {}, blobs, periods,
    get: async (k) => (blobs.has(k) ? structuredClone(blobs.get(k)) : null),
    put: async (k, v) => { blobs.set(k, v); },
    periods_: periods,
    periodsApi: null,
    // used by lib/admin.js
    periodsList: async (s) => [...(periods.get(s)?.values() || [])].map((r) => structuredClone(r))
  };
};
const withPeriods = (store) => { store.periods = { list: store.periodsList, get: async () => null, put: async () => {} }; store.periodsData = store.periods_; return store; };
const rec = (period, extra = {}) => ({
  period, kind: 'annual', periodEnd: `20${period.slice(2, 4)}-12-31`, fiscalLabel: period, price: 1, capturedAt: 'a', revisedAt: null, scoredAt: null,
  raw: {}, metrics: {}, scores: {}, methods: {}, ...extra
});
// Build routes around a fake run. `mutate(store)` changes the saved periods; `gate` can hold the run open.
const build = ({ initial = {}, mutate = () => {}, gate = null, runResult, deadlineMs, lambdaMode = false, jobs = createJobRegistry() } = {}) => {
  const store = withPeriods(makeStore(initial));
  const runs = [];
  const captureJob = {
    trackedList: async () => ({ symbols: [], total: 0 }),
    run: async (opts) => {
      runs.push(opts);
      if (opts.onProgress) opts.onProgress(0, (opts.symbols || [])[0], { total: 1 });
      if (gate) await gate;
      mutate(store);
      return runResult || { done: 1, failed: 0, written: 1, results: [{ symbol: (opts.symbols || [])[0], status: 'ok' }] };
    }
  };
  const routes = createAdminRoutes({ store, logger: quiet, jobs, captureJob, lambdaMode, ...(deadlineMs ? { recaptureDeadlineMs: deadlineMs } : {}) });
  return { routes, store, jobs, runs, captureJob };
};
const post = (routes, symbol = 'AAA', s = ADMIN) => routes[KEY]({ params: { symbol }, headers: {}, cookies: {}, method: 'POST' }, s);

// ---- registration, request to the job, response shape
{
  const t = build({
    initial: { AAA: [rec('FY2024', { raw: { TotalRevenue: 100 } })] },
    mutate: (store) => { store.periodsData.get('AAA').get('FY2024').raw.TotalRevenue = 110; store.periodsData.get('AAA').set('FY2025', rec('FY2025', { raw: { TotalRevenue: 120 } })); }
  });
  ok(typeof t.routes[KEY] === 'function', 'POST /api/admin/stocks/:symbol/capture is registered');
  const r = await post(t.routes);
  ok(r.status === 200, `status 200 (got ${r.status} ${JSON.stringify(r.body)})`);
  const o = t.runs[0] || {};
  ok(t.runs.length === 1 && JSON.stringify(o.symbols) === '["AAA"]' && o.timeBudgetMs === Infinity && o.source === 'server' && o.startedBy === 'admin@example.com', 'the job runs once for that one symbol, with no time budget, as source server and startedBy the admin');
  ok(Object.keys(r.body).sort().join() === 'added,changes,ms,rescored,revised,unchanged', `body keys are ms, added, revised, rescored, unchanged, changes (got ${Object.keys(r.body).join()})`);
  ok(r.body.added === 1 && r.body.revised === 1 && r.body.rescored === 0 && r.body.unchanged === 0, `counts (got ${JSON.stringify(r.body)})`);
  ok(typeof r.body.ms === 'number' && r.body.ms >= 0, 'ms is a duration in milliseconds');
  ok(!t.jobs.isRunning('capture'), 'the capture slot is released after the run');
  const e = r.body.changes.find((c) => c.period === 'FY2024');
  ok(e && e.change === 'revised' && e.item === 'TotalRevenue' && e.section === 'raw' && e.before === 100 && e.after === 110, `a changed reported value is a revised entry (got ${JSON.stringify(e)})`);
  ok(r.body.changes.some((c) => c.period === 'FY2025' && c.change === 'added' && c.item === 'TotalRevenue' && c.before === null && c.after === 120), 'a new period gives added entries with before null');
  ok(!JSON.stringify(r.body).includes('@'), 'no email in the response');
}
// ---- invalid symbol, run failure, Lambda
{
  const t = build();
  for (const bad of ['bad!sym', '', 'A'.repeat(16)]) {
    const r = await post(t.routes, bad);
    ok(r.status === 400 && t.runs.length === 0, `invalid symbol ${JSON.stringify(bad)} gets 400 and starts nothing (got ${r.status})`);
  }
  const failed = build({ runResult: { done: 0, failed: 1, written: 0, results: [{ symbol: 'AAA', status: 'failed', note: 'Yahoo returned 429' }] } });
  const f = await post(failed.routes);
  ok(f.status === 502 && /re-capture failed/i.test(f.body.error) && !failed.jobs.isRunning('capture'), `a failed stock gives 502 and frees the slot (got ${f.status})`);
  const throwing = build();
  throwing.captureJob.run = async () => { throw new Error('store down'); };
  const th = await post(throwing.routes);
  ok(th.status === 502 && !JSON.stringify(th.body).includes('store down') && !throwing.jobs.isRunning('capture'), 'a thrown run gives 502 with a plain message and frees the slot');
  const lam = build({ lambdaMode: true });
  ok(lam.routes[KEY] === undefined, 'the route is not registered in Lambda mode (so the handler answers 404)');
  ok(typeof lam.routes['GET /api/admin/stocks/:symbol'] === 'function' && typeof lam.routes['GET /api/admin/capture/log'] === 'function', 'the stock and log reads are registered in Lambda mode');
}
// ---- 409 while a capture runs; Property 29
{
  const blocked = async (label, arrange) => {
    const t = build({ initial: { AAA: [rec('FY2024', { raw: { TotalRevenue: 1 } })] } });
    await arrange(t);
    t.store.blobs.set(RESUME, { symbol: 'KEEP', index: 3 });
    const before = JSON.stringify([...t.store.blobs]);
    const recap = await post(t.routes);
    const start = t.routes['POST /api/admin/capture/run'] ? await t.routes['POST /api/admin/capture/run']({ headers: {}, cookies: {} }, ADMIN) : { status: 409 };
    const clear = await t.routes['POST /api/admin/capture/resume/clear']({ headers: {}, cookies: {} }, ADMIN);
    ok(recap.status === 409 && start.status === 409 && clear.status === 409, `${label}: re-capture, start and clear-resume all answer 409 (got ${recap.status}, ${start.status}, ${clear.status})`);
    ok(t.runs.length === 0 && JSON.stringify([...t.store.blobs]) === before, `${label}: nothing ran and nothing was written`);
  };
  await blocked('registry slot held', (t) => t.jobs.start('capture', { source: 'cli' }));
  await blocked('fresh foreign progress record', (t) => t.store.blobs.set(PROGRESS, { startedAt: Date.now(), index: 1, total: 4, symbol: 'ZZZ', source: 'cli', heartbeatAt: Date.now() }));
  // A stale foreign record does not block.
  const t = build();
  t.store.blobs.set(PROGRESS, { startedAt: 1, heartbeatAt: Date.now() - 10 * 60 * 1000, source: 'cli' });
  ok((await post(t.routes)).status === 200, 'a stale foreign progress record does not block a re-capture');
  // Two requests at once: only one runs.
  let release;
  const gate = new Promise((res) => { release = res; });
  const two = build({ gate });
  const first = post(two.routes);
  await new Promise((r) => setTimeout(r, 10));
  const second = await post(two.routes, 'BBB');
  ok(second.status === 409 && two.runs.length === 1, 'a second re-capture while one runs gets 409');
  release();
  ok((await first).status === 200 && !two.jobs.isRunning('capture'), 'the first completes and frees the slot');
  const prop = fc.asyncProperty(fc.constantFrom('registry', 'progress'), fc.constantFrom('AAA', 'KBANK.BK', 'NVDA'), async (kind, sym) => {
    const x = build();
    if (kind === 'registry') x.jobs.start('capture', {}); else x.store.blobs.set(PROGRESS, { heartbeatAt: Date.now(), source: 'cli' });
    const r = await post(x.routes, sym);
    const s = await x.routes['POST /api/admin/capture/run']({ headers: {}, cookies: {} }, ADMIN);
    const c = await x.routes['POST /api/admin/capture/resume/clear']({ headers: {}, cookies: {} }, ADMIN);
    return r.status === 409 && s.status === 409 && c.status === 409 && x.runs.length === 0;
  });
  try { await fc.assert(prop, { numRuns: 60 }); ok(true, 'Property 29: a running capture always blocks a start, a clear-resume and a re-capture'); }
  catch (e) { ok(false, `Property 29 failed: ${String(e.message).split('\n')[0]}`); }
}
// ---- 504 and slot release when the run ends
{
  let release;
  const gate = new Promise((res) => { release = res; });
  const t = build({ gate, deadlineMs: 40, initial: { AAA: [rec('FY2024')] } });
  const r = await post(t.routes);
  ok(r.status === 504 && r.body.error === 'Re-capture timed out', `an overrunning run gets 504 "Re-capture timed out" (got ${r.status} ${JSON.stringify(r.body)})`);
  ok(t.jobs.isRunning('capture'), 'the slot stays held while the run is still going');
  const again = await post(t.routes, 'BBB');
  ok(again.status === 409, 'a new re-capture is refused while the slot is held');
  release();
  await new Promise((res) => setTimeout(res, 30));
  ok(!t.jobs.isRunning('capture'), 'the slot is released when the run ends');
}
// ---- Property 28: the reported changes equal the real diff
{
  const SECTIONS = ['raw', 'metrics', 'scores'];
  const val = fc.option(fc.integer({ min: -50, max: 50 }), { nil: undefined });
  const keys = ['a', 'b', 'c'];
  const section = fc.tuple(...keys.map(() => val));
  const recordArb = fc.record({ raw: section, metrics: section, scores: section });
  const toRec = (period, r) => {
    const out = rec(period);
    SECTIONS.forEach((s) => { keys.forEach((k, i) => { if (r[s][i] !== undefined) out[s][k] = r[s][i]; }); });
    return out;
  };
  const world = fc.record({
    before: fc.array(fc.option(recordArb, { nil: null }), { minLength: 0, maxLength: 4 }),
    after: fc.array(fc.option(recordArb, { nil: null }), { minLength: 0, maxLength: 4 })
  });
  // The expected result, computed here on its own.
  const expected = (before, after) => {
    const set = new Set();
    const counts = { added: 0, revised: 0, rescored: 0, unchanged: 0 };
    for (const [period, a] of after) {
      const b = before.get(period);
      let revised = false;
      let rescored = false;
      for (const s of SECTIONS) {
        for (const k of new Set([...Object.keys(a[s]), ...Object.keys(b ? b[s] : {})])) {
          const x = b ? b[s][k] : undefined;
          const y = a[s][k];
          if (JSON.stringify(x) !== JSON.stringify(y)) {
            set.add(`${period}|${s}|${k}|${!b ? 'added' : s === 'raw' ? 'revised' : 're-scored'}`);
            if (b) { if (s === 'raw') revised = true; else rescored = true; }
          }
        }
      }
      if (!b) counts.added++; else if (revised) counts.revised++; else if (rescored) counts.rescored++; else counts.unchanged++;
    }
    return { set, counts };
  };
  const prop = fc.asyncProperty(world, async ({ before, after }) => {
    const bRecs = before.map((r, i) => (r ? toRec(`FY${2000 + i}`, r) : null)).filter(Boolean);
    const aRecs = after.map((r, i) => (r ? toRec(`FY${2000 + i}`, r) : null)).filter(Boolean);
    // After the run every earlier period is still saved (a capture never deletes), so keep the union.
    const afterMap = new Map(bRecs.map((r) => [r.period, r]));
    for (const r of aRecs) afterMap.set(r.period, r);
    const t = build({ initial: { AAA: bRecs }, mutate: (store) => { store.periodsData.set('AAA', new Map([...afterMap].map(([k, v]) => [k, structuredClone(v)]))); } });
    const res = await post(t.routes);
    if (res.status !== 200) return false;
    const exp = expected(new Map(bRecs.map((r) => [r.period, r])), afterMap);
    const got = new Set(res.body.changes.map((c) => `${c.period}|${c.section}|${c.item}|${c.change}`));
    const same = got.size === exp.set.size && [...got].every((x) => exp.set.has(x)) && res.body.changes.length === exp.set.size;
    const c = exp.counts;
    return same && res.body.added === c.added && res.body.revised === c.revised && res.body.rescored === c.rescored && res.body.unchanged === c.unchanged;
  });
  try { await fc.assert(prop, { numRuns: 150 }); ok(true, 'Property 28: the reported changes equal the actual diff between before and after'); }
  catch (e) { ok(false, `Property 28 failed: ${String(e.message).split('\n')[0]}`); }
}
console.log(fail ? `\n${fail} check(s) FAILED` : '\nAll admin re-capture checks passed');
process.exit(fail ? 1 : 0);
