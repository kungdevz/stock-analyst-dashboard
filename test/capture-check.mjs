// Capture_Job checks (offline: fake store, fake buildFull, fake clock; no network, no database).
import { createRequire } from 'node:module';
import fc from 'fast-check';
const require = createRequire(import.meta.url);
const { runCapture, RESUME_KEY, LAST_RUN_KEY } = require('../lib/capture.js');

let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };
const quiet = { error() {}, log() {}, warn() {}, info() {} };

// In-memory stand-in for lib/store.js (generic blob get/put plus the periods table).
const fakeStore = () => {
  const blobs = new Map();
  const periods = new Map();
  return {
    blobs,
    get: async (key) => (blobs.has(key) ? blobs.get(key) : null),
    put: async (key, value) => { blobs.set(key, value); },
    periods: {
      get: async (s, p) => periods.get(`${s}|${p}`) || null,
      put: async (s, p, rec) => { periods.set(`${s}|${p}`, rec); },
      list: async (s) => [...periods].filter(([k]) => k.startsWith(`${s}|`)).map(([, v]) => v)
    }
  };
};

const COST = 10; // fake milliseconds each symbol takes
const clockedRun = async (store, symbols, timeBudgetMs) => {
  let t = 1000;
  const seen = [];
  const buildFull = async (symbol) => { seen.push(symbol); t += COST; return { timeseries: {} }; };
  const result = await runCapture({ store, buildFull, symbols, timeBudgetMs, now: () => t, logger: quiet });
  return { result, seen };
};

// Feature: quarterly-history, Property 11: A capture run sets a resume point exactly when it does not finish the list, and clears it when it does
// **Validates: Requirements 9.2, 9.3, 9.4**
{
  const prop = fc.asyncProperty(
    fc.uniqueArray(fc.stringMatching(/^[A-Z]{1,5}$/), { maxLength: 12 }),
    fc.integer({ min: 0, max: 150 }),
    async (symbols, budget) => {
      const store = fakeStore();
      const expectedDone = Math.min(symbols.length, Math.ceil(budget / COST));
      const finishes = expectedDone === symbols.length;

      const first = await clockedRun(store, symbols, budget);
      const resume = store.blobs.get(RESUME_KEY);
      const last = store.blobs.get(LAST_RUN_KEY);
      if (first.seen.length !== expectedDone) return false;
      if (finishes) {
        if (resume) return false;
        if (first.result.resumePointRemains || last.resumePointRemains) return false;
        return true;
      }
      // Unfinished: resume point names the next symbol and the status says it remains.
      if (!resume || resume.symbol !== symbols[expectedDone]) return false;
      if (!first.result.resumePointRemains || !last.resumePointRemains) return false;

      // A later run with enough budget continues from the resume point and clears it.
      const second = await clockedRun(store, symbols, Number.MAX_SAFE_INTEGER);
      if (JSON.stringify(second.seen) !== JSON.stringify(symbols.slice(expectedDone))) return false;
      if (store.blobs.get(RESUME_KEY)) return false;
      return !second.result.resumePointRemains && !store.blobs.get(LAST_RUN_KEY).resumePointRemains;
    });
  try { await fc.assert(prop, { numRuns: 200 }); } catch (e) { ok(false, `Property 11 failed: ${e.message}`); }
  console.log('Property 11 done');
}

// Feature: quarterly-history, Property 12: A failure for one symbol does not stop the run and is reflected only in that symbol's outcome
// **Validates: Requirements 9.6**
{
  const prop = fc.asyncProperty(
    fc.uniqueArray(fc.stringMatching(/^[A-Z]{1,5}$/), { minLength: 1, maxLength: 12 }),
    fc.array(fc.boolean(), { minLength: 12, maxLength: 12 }),
    async (symbols, flags) => {
      const failing = new Set(symbols.filter((_, i) => flags[i]));
      const store = fakeStore();
      const seen = [];
      const buildFull = async (symbol) => {
        seen.push(symbol);
        if (failing.has(symbol)) throw new Error(`boom ${symbol}`);
        return { timeseries: {} };
      };
      const result = await runCapture({ store, buildFull, symbols, timeBudgetMs: Number.MAX_SAFE_INTEGER, logger: quiet });
      // Every symbol was attempted, in order, despite failures.
      if (JSON.stringify(seen) !== JSON.stringify(symbols)) return false;
      // Failures are counted and attributed only to the failing symbols.
      if (result.failed !== failing.size || result.done !== symbols.length - failing.size) return false;
      if (JSON.stringify(result.failures.map((f) => f.symbol)) !== JSON.stringify(symbols.filter((s) => failing.has(s)))) return false;
      if (!result.failures.every((f) => f.error === `boom ${f.symbol}`)) return false;
      // Run finished: no resume point; last-run status reflects the counts.
      const last = store.blobs.get(LAST_RUN_KEY);
      return !store.blobs.get(RESUME_KEY) && !result.resumePointRemains
        && last.done === result.done && last.failed === result.failed && !last.resumePointRemains;
    });
  try { await fc.assert(prop, { numRuns: 200 }); } catch (e) { ok(false, `Property 12 failed: ${e.message}`); }
  console.log('Property 12 done');
}

// Example tests for the capture run (task 6.6)
// **Validates: Requirements 9.1, 9.5, 9.7, 9.8**
{
  const fixtureTs = {
    TotalRevenue: {
      annual: [{ date: '2024-09-30', value: 100 }, { date: '2025-09-30', value: 120 }],
      quarterly: [{ date: '2025-06-30', value: 28 }, { date: '2025-09-30', value: 32 }]
    },
    NetIncome: { annual: [{ date: '2025-09-30', value: null }], quarterly: [{ date: '2025-09-30', value: 5 }] }
  };
  const expectedKeys = ['FY2024', 'FY2025', '2025-Q2', '2025-Q3'];
  const symbols = ['AAA', 'BBB'];
  const logs = [];
  const logger = { error: (m) => logs.push(String(m)), log: (m) => logs.push(String(m)), warn: (m) => logs.push(String(m)), info: (m) => logs.push(String(m)) };
  let t = 1000;
  const now = () => (t += 1);
  const buildFull = async () => ({ timeseries: structuredClone(fixtureTs) });
  const snapshot = async (store) => JSON.stringify(await Promise.all(symbols.map((s) => store.periods.list(s))));
  const store = fakeStore();

  // 9.1: a full run writes every fixture period for every symbol
  const first = await runCapture({ store, buildFull, symbols, timeBudgetMs: Number.MAX_SAFE_INTEGER, now, logger });
  for (const s of symbols) {
    const list = await store.periods.list(s);
    ok(expectedKeys.every((k) => list.some((r) => r.period === k)), `full run wrote every fixture period for ${s}`);
  }
  ok(first.done === 2 && first.failed === 0 && first.written === 8, 'first run: 2 done, 0 failed, 8 periods written');

  // 9.5: a second run on unchanged data leaves the table identical, revisedAt included
  const before = await snapshot(store);
  let puts = 0;
  const origPut = store.periods.put;
  store.periods.put = async (...a) => { puts++; return origPut(...a); };
  const second = await runCapture({ store, buildFull, symbols, timeBudgetMs: Number.MAX_SAFE_INTEGER, now, logger });
  ok(await snapshot(store) === before, 'second run on unchanged data leaves Periods_Table identical');
  ok(puts === 0 && second.written === 0, 'second run writes nothing');
  store.periods.put = origPut;

  // 9.8: last-run status is saved with counts and times
  const last = store.blobs.get(LAST_RUN_KEY);
  ok(last && last.done === 2 && last.failed === 0 && last.resumePointRemains === false, 'last-run status saved with counts');
  ok(typeof last.startedAt === 'number' && last.endedAt >= last.startedAt, 'last-run status has start and end times');

  // 9.8: a failing status write is logged, not thrown
  const badStore = fakeStore();
  badStore.put = async (key, value) => { if (key === LAST_RUN_KEY) throw new Error('status down'); badStore.blobs.set(key, value); };
  let threw = false;
  try { await runCapture({ store: badStore, buildFull, symbols: ['AAA'], now, logger }); } catch { threw = true; }
  ok(!threw, 'failed last-run write does not throw');

  // 9.7: failure is logged by symbol and message only; no email, cookie or crumb text in any log
  const failStore = fakeStore();
  const failing = async (s) => { if (s === 'BBB') throw new Error('Yahoo returned 429'); return { timeseries: structuredClone(fixtureTs) }; };
  const r = await runCapture({ store: failStore, buildFull: failing, symbols, now, logger });
  ok(r.failed === 1 && r.done === 1, 'one failure counted, run continued');
  ok(logs.some((l) => l.includes('BBB') && l.includes('Yahoo returned 429')), 'failure log names symbol and error message');
  ok(logs.every((l) => !/@|cookie|crumb/i.test(l)), 'log output has no email, cookie or crumb text');
}

// Re-scoring is not a revision (category-tabs task 3.1)
// **Validates: Requirements 3.1, 3.2, 3.3**
{
  const tsWith = (rev) => ({ TotalRevenue: { annual: [{ date: '2025-09-30', value: rev }], quarterly: [{ date: '2025-09-30', value: 32 }] } });
  const buildWith = (rev) => async () => ({ timeseries: tsWith(rev) });
  let t = Date.UTC(2026, 0, 1);
  const now = () => (t += 1000);
  const store = fakeStore();
  const run = () => runCapture({ store, buildFull: buildWith(120), symbols: ['AAA'], timeBudgetMs: Number.MAX_SAFE_INTEGER, now, logger: quiet });
  await run();
  const fy = () => store.periods.get('AAA', 'FY2025');

  // Derived-only change: tamper with the saved metrics/methods/valueSource, then capture the same raw data.
  const saved = await fy();
  ok(saved && Object.keys(saved.metrics).length > 0, 'fixture produces derived metrics to tamper with');
  const mKey = Object.keys(saved.metrics)[0];
  store.periods.put('AAA', 'FY2025', { ...saved, metrics: { ...saved.metrics, [mKey]: { ...saved.metrics[mKey], value: 999 } },
    methods: { ...saved.methods, priceChange1Day: 'stale' }, valueSource: { ...saved.valueSource, [mKey]: 'stale' } });
  const tampered = await fy();
  const r1 = await run();
  const afterScore = await fy();
  ok(r1.written === 1, 'a derived-only change writes the record');
  ok(JSON.stringify(afterScore.metrics) === JSON.stringify(saved.metrics), 'derived-only change: metrics restored');
  ok(typeof afterScore.scoredAt === 'string' && afterScore.scoredAt !== tampered.scoredAt, 'derived-only change sets scoredAt');
  ok(afterScore.revisedAt === saved.revisedAt && afterScore.revisedAt === null, 'derived-only change keeps revisedAt');
  ok(JSON.stringify(afterScore.raw) === JSON.stringify(saved.raw), 'derived-only change keeps raw');

  // A second unchanged capture writes nothing.
  const tableBefore = JSON.stringify(await store.periods.list('AAA'));
  let puts = 0;
  const origPut = store.periods.put;
  store.periods.put = async (...a) => { puts++; return origPut(...a); };
  const r2 = await run();
  ok(puts === 0 && r2.written === 0 && JSON.stringify(await store.periods.list('AAA')) === tableBefore, 'second unchanged capture writes nothing and leaves the table identical');
  store.periods.put = origPut;

  // A changed statement value sets revisedAt and leaves scoredAt untouched by the revision rule.
  const r3 = await runCapture({ store, buildFull: buildWith(130), symbols: ['AAA'], timeBudgetMs: Number.MAX_SAFE_INTEGER, now, logger: quiet });
  const afterRaw = await fy();
  ok(r3.written >= 1 && afterRaw.raw.TotalRevenue === 130, 'a raw change is written');
  ok(typeof afterRaw.revisedAt === 'string' && afterRaw.revisedAt !== null, 'a raw change sets revisedAt');
}

if (fail) { console.log(`${fail} failure(s)`); process.exit(1); }
console.log('capture-check OK');
