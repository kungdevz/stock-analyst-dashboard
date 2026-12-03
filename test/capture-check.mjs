// Capture_Job checks (offline: fake store, fake buildFull, fake clock; no network, no database).
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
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

// Capture status records (admin-console task 1.1): capture:runs, capture:progress.
// Written by runCapture itself (options source, startedBy); lib/capture-job.js (task 2.4) wraps it later.
// **Validates: Requirements 11.2-11.11, 15.3**
{
  const RUNS = 'capture:runs';
  const PROGRESS = 'capture:progress';
  const tsFixture = { TotalRevenue: { annual: [{ date: '2025-09-30', value: 120 }], quarterly: [{ date: '2025-09-30', value: 32 }] } };
  const okBuild = async () => ({ timeseries: structuredClone(tsFixture) });
  const clock = (start = 1_000_000) => { let t = start; return () => (t += 5); };
  // Store that logs every put to the status keys, in order.
  const recordingStore = () => {
    const s = fakeStore();
    s.progressWrites = [];
    const base = s.put;
    s.put = async (key, value, ...rest) => {
      if (key === PROGRESS) s.progressWrites.push(structuredClone(value));
      return base(key, value, ...rest);
    };
    return s;
  };
  const section = async (name, fn) => {
    try { await fn(); } catch (e) { ok(false, `${name}: threw ${e.message}`); }
  };

  await section('Run_History trimming', async () => {
    const store = recordingStore();
    const now = clock();
    for (let i = 0; i < 25; i++) {
      await runCapture({ store, buildFull: okBuild, symbols: [`S${i}`], now, logger: quiet, source: 'cli' });
    }
    const runs = store.blobs.get(RUNS);
    ok(Array.isArray(runs) && runs.length === 20, `capture:runs holds 20 records after 25 runs (got ${Array.isArray(runs) ? runs.length : runs})`);
    if (Array.isArray(runs) && runs.length > 1) {
      ok(runs.every((r, i) => i === 0 || runs[i - 1].endedAt >= r.endedAt), 'capture:runs is newest first');
      ok(runs[0].done === 1 && runs[0].failed === 0 && typeof runs[0].written === 'number', 'run record has done, failed, written');
      ok(typeof runs[0].startedAt === 'number' && runs[0].endedAt >= runs[0].startedAt, 'run record has start and end times');
      ok(runs[0].resumePointRemains === false, 'run record has resumePointRemains');
    }
  });

  await section('failure limits', async () => {
    const store = recordingStore();
    const symbols = Array.from({ length: 60 }, (_, i) => `F${i}`);
    const buildFull = async () => { throw new Error('x'.repeat(500)); };
    const result = await runCapture({ store, buildFull, symbols, timeBudgetMs: Number.MAX_SAFE_INTEGER, now: clock(), logger: quiet, source: 'cli' });
    const rec = (store.blobs.get(RUNS) || [])[0];
    ok(!!rec, 'run record written for a run with failures');
    if (rec) {
      ok(rec.failed === 60 && result.failed === 60, 'failed count stays the full 60');
      ok(Array.isArray(rec.failures) && rec.failures.length === 50, `run record keeps at most 50 failures (got ${rec.failures?.length})`);
      ok((rec.failures || []).every((f) => typeof f.symbol === 'string' && typeof f.error === 'string' && f.error.length <= 200), 'each failure is { symbol, error } with error <= 200 chars');
    }
  });

  await section('progress lifecycle (normal run)', async () => {
    const store = recordingStore();
    const symbols = ['AAA', 'BBB', 'CCC'];
    const seenAtSymbol = [];
    const buildFull = async (symbol) => { seenAtSymbol.push([symbol, structuredClone(store.blobs.get(PROGRESS))]); return { timeseries: structuredClone(tsFixture) }; };
    await runCapture({ store, buildFull, symbols, timeBudgetMs: Number.MAX_SAFE_INTEGER, now: clock(), logger: quiet, source: 'server', startedBy: 'admin@example.com' });
    const first = store.progressWrites[0];
    ok(first && first.index === 0 && first.total === 3 && first.source === 'server', 'progress written first with index 0, total, source');
    ok(first && typeof first.startedAt === 'number' && typeof first.heartbeatAt === 'number' && typeof first.symbol === 'string', 'progress has startedAt, symbol, heartbeatAt');
    const indexes = seenAtSymbol.map(([, p]) => p?.index);
    ok(JSON.stringify(indexes) === '[0,1,2]', `progress index rises per symbol (got ${JSON.stringify(indexes)})`);
    ok(seenAtSymbol.every(([s, p]) => p && p.symbol === s), 'progress names the symbol being captured');
    ok(store.blobs.has(PROGRESS) && store.blobs.get(PROGRESS) === null, 'progress is null after a normal end');
  });

  await section('progress cleared after aborted run', async () => {
    const store = recordingStore();
    // A store outage inside a symbol aborts the run (a plain buildFull failure is a per-symbol failure).
    store.periods.list = async () => { throw new Error('periods down'); };
    let threw = false;
    try { await runCapture({ store, buildFull: okBuild, symbols: ['AAA', 'BBB'], now: clock(), logger: quiet, source: 'cli' }); } catch { threw = true; }
    ok(threw, 'store outage aborts the run');
    ok(store.progressWrites.length > 0, 'progress was written before the abort');
    ok(store.blobs.has(PROGRESS) && store.blobs.get(PROGRESS) === null, 'progress is null after an aborted run');
    const rec = (store.blobs.get(RUNS) || [])[0];
    ok(!!rec, 'aborted run still leaves a run record');
  });

  await section('source and startedBy', async () => {
    for (const source of ['cli', 'server', 'lambda']) {
      const store = recordingStore();
      const args = { store, buildFull: okBuild, symbols: ['AAA'], now: clock(), logger: quiet, source };
      if (source === 'server') args.startedBy = 'admin@example.com';
      else args.startedBy = 'ignored@example.com';
      await runCapture(args);
      const rec = (store.blobs.get(RUNS) || [])[0];
      ok(rec && rec.source === source, `run record carries source ${source}`);
      if (rec) {
        if (source === 'server') ok(rec.startedBy === 'admin@example.com', 'server run record has startedBy');
        else ok(!rec.startedBy, `${source} run record has no startedBy`);
      }
    }
  });

  await section('last-run record unchanged', async () => {
    const store = recordingStore();
    const lastWrites = [];
    const base = store.put;
    store.put = async (key, value, ...rest) => { if (key === LAST_RUN_KEY) lastWrites.push(value); return base(key, value, ...rest); };
    await runCapture({ store, buildFull: okBuild, symbols: ['AAA'], now: clock(), logger: quiet, source: 'cli' });
    ok(lastWrites.length === 1, 'capture:last-run is written exactly once');
    const keys = Object.keys(lastWrites[0] || {}).sort().join(',');
    ok(keys === 'done,endedAt,failed,resumePointRemains,startedAt', `capture:last-run has the same fields as before (got ${keys})`);
  });

  await section('status write failures do not change the result', async () => {
    const symbols = ['AAA', 'BBB', 'CCC'];
    const buildFull = async (s) => { if (s === 'BBB') throw new Error('boom'); return { timeseries: structuredClone(tsFixture) }; };
    const baseline = await runCapture({ store: recordingStore(), buildFull, symbols, now: clock(), logger: quiet, source: 'cli' });
    const logs = [];
    const logger = { error: (m) => logs.push(String(m)), log() {}, warn() {}, info() {} };
    const store = recordingStore();
    const base = store.put;
    store.put = async (key, value, ...rest) => {
      if (key === RUNS || key === PROGRESS) throw new Error(`status write down ${key}`);
      return base(key, value, ...rest);
    };
    let result; let threw = false;
    try { result = await runCapture({ store, buildFull, symbols, now: clock(), logger, source: 'cli' }); } catch { threw = true; }
    ok(!threw, 'failing status writes do not throw');
    ok(result && result.done === baseline.done && result.failed === baseline.failed && result.written === baseline.written, 'counts unchanged when status writes fail');
    ok(logs.some((l) => l.includes('status write down')), 'status write failure is logged with its message');
  });
}

// Shared capture job (admin-console task 2.3): lib/capture-job.js and scripts/capture.mjs.
// lib/capture-job.js is created by task 2.4; until then these checks fail instead of crashing the suite.
// **Validates: Requirements 5.7, 7.3, 12.1-12.8**
{
  const section = async (name, fn) => {
    try { await fn(); } catch (e) { ok(false, `${name}: threw ${e.message}`); }
  };
  const path = require('node:path');
  const fs = require('node:fs');
  const os = require('node:os');
  const { spawnSync } = require('node:child_process');
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const stubFile = path.join(root, 'test', 'capture-cli-stubs.cjs');
  const apiFile = path.join(root, 'lib', 'api.js');

  // Stub lib/api.js (Yahoo) in this process so the job's own buildFull/peersOf setup runs offline.
  const origApi = require.cache[apiFile];
  const stubApi = {
    createApi: () => ({
      sectorPeers: async () => [],
      full: async (symbol) => ({ status: 200, body: { symbol, summary: { assetProfile: {} },
        timeseries: { TotalRevenue: { annual: [{ date: '2025-09-30', value: 120 }], quarterly: [{ date: '2025-09-30', value: 32 }] } } } })
    })
  };
  require.cache[apiFile] = { id: apiFile, filename: apiFile, loaded: true, exports: stubApi, children: [], paths: [] };

  let jobMod = null;
  try { jobMod = require('../lib/capture-job.js'); } catch (e) { ok(false, `lib/capture-job.js loads (${e.code || e.message})`); }

  const jobStore = (watch = ['AAA', 'BBB']) => {
    const s = fakeStore();
    s.users = { list: async () => [{ watchlist: watch }] };
    return s;
  };

  await section('createCaptureJob.run', async () => {
    if (!jobMod || typeof jobMod.createCaptureJob !== 'function') { ok(false, 'createCaptureJob is exported'); return; }
    const store = jobStore();
    const job = jobMod.createCaptureJob({ store, logger: quiet });
    const progress = [];
    const r = await job.run({ source: 'server', startedBy: 'admin@example.com', onProgress: (i, s) => progress.push([i, s]), timeBudgetMs: 60000 });
    const keys = Object.keys(r || {}).sort().join(',');
    ok(keys === 'done,endedAt,failed,failures,results,resumePointRemains,startedAt,written', `run returns the runCapture result shape (got ${keys})`);
    ok(r && r.done === 2 && r.failed === 0 && r.written === 4, `run captured both symbols (got ${JSON.stringify(r)})`);
    ok(JSON.stringify(progress) === '[[0,"AAA"],[1,"BBB"]]', `run calls onProgress per symbol (got ${JSON.stringify(progress)})`);
    const runs = store.blobs.get('capture:runs');
    ok(Array.isArray(runs) && runs[0] && runs[0].source === 'server' && runs[0].startedBy === 'admin@example.com', 'run prepends a run record with source and startedBy');
    ok(store.blobs.has('capture:progress') && store.blobs.get('capture:progress') === null, 'progress record is null after the run');
    ok(store.blobs.get('capture:last-run')?.done === 2, 'capture:last-run is written');
    ok(await store.periods.get('AAA', 'FY2025') !== null, 'run wrote period records');
  });

  await section('trackedList', async () => {
    if (!jobMod || typeof jobMod.createCaptureJob !== 'function') { ok(false, 'createCaptureJob is exported (trackedList)'); return; }
    const store = jobStore();
    const stamp = (period, kind, periodEnd, capturedAt, revisedAt, scoredAt) => ({ period, kind, periodEnd, capturedAt, revisedAt, scoredAt });
    await store.periods.put('AAA', 'FY2024', stamp('FY2024', 'annual', '2024-09-30', '2025-01-01T00:00:00.000Z', null, '2025-03-01T00:00:00.000Z'));
    await store.periods.put('AAA', 'FY2025', stamp('FY2025', 'annual', '2025-09-30', '2025-02-01T00:00:00.000Z', '2025-09-01T00:00:00.000Z', null));
    await store.periods.put('AAA', '2025-Q3', stamp('2025-Q3', 'quarterly', '2025-09-30', '2025-02-01T00:00:00.000Z', null, '2025-06-01T00:00:00.000Z'));
    const job = jobMod.createCaptureJob({ store, logger: quiet });
    const plain = await job.trackedList();
    ok(Array.isArray(plain) && JSON.stringify(plain) === '["AAA","BBB"]', `trackedList() is a plain array of symbols (got ${JSON.stringify(plain)})`);
    const rich = await job.trackedList({ withSources: true });
    const rows = Array.isArray(rich) ? rich : rich?.symbols;
    ok(Array.isArray(rows) && rows.length === 2 && rows.every((r) => typeof r === 'object' && 'source' in r && 'lastCapture' in r), 'trackedList({ withSources: true }) adds source and lastCapture per symbol');
    const by = new Map((rows || []).map((r) => [r.symbol, r]));
    ok(by.get('AAA')?.lastCapture === '2025-09-01T00:00:00.000Z', `lastCapture is the max of capturedAt, revisedAt, scoredAt (got ${by.get('AAA')?.lastCapture})`);
    ok(by.get('BBB')?.lastCapture === null, 'lastCapture is null with no period records');
    ok(typeof by.get('AAA')?.source === 'string' && by.get('AAA').source.startsWith('watchlist'), 'source labels a watch-listed symbol');
  });

  if (origApi) require.cache[apiFile] = origApi; else delete require.cache[apiFile];

  // Capture_CLI against the stub store/api (test/capture-cli-stubs.cjs).
  const cli = (args, env = {}) => {
    const writes = path.join(os.tmpdir(), `capture-cli-writes-${process.pid}-${Math.random().toString(36).slice(2)}.log`);
    const r = spawnSync(process.execPath, ['--require', stubFile, path.join(root, 'scripts', 'capture.mjs'), ...args], {
      cwd: root, encoding: 'utf8', timeout: 60000,
      env: { ...process.env, CAPTURE_STUB_WRITES: writes, ...env }
    });
    const written = fs.existsSync(writes) ? fs.readFileSync(writes, 'utf8').split('\n').filter(Boolean) : [];
    fs.rmSync(writes, { force: true });
    return { code: r.status, out: r.stdout || '', err: r.stderr || '', written };
  };

  await section('CLI summary line', async () => {
    const r = cli([], { CAPTURE_STUB_SYMBOLS: 'AAA,BBB' });
    ok(/^capture: 2 done, 0 failed, 4 period\(s\) written, resume point none$/m.test(r.out), `summary line (got ${JSON.stringify(r.out)} ${JSON.stringify(r.err)})`);
    ok(r.code === 0, `exit code 0 with no failures (got ${r.code})`);
    ok(r.written.includes('put capture:runs'), 'CLI run writes the capture:runs status record');
  });

  await section('CLI failures exit 1', async () => {
    const r = cli([], { CAPTURE_STUB_SYMBOLS: 'AAA,BAD', CAPTURE_STUB_BAD: 'BAD' });
    ok(/^capture: 1 done, 1 failed, 2 period\(s\) written, resume point none$/m.test(r.out), `summary line with a failure (got ${JSON.stringify(r.out)})`);
    ok(r.code === 1, `exit code 1 on any failure (got ${r.code})`);
  });

  await section('CLI cannot start', async () => {
    const r = cli([], { CAPTURE_STUB_SYMBOLS: 'AAA', CAPTURE_STUB_FAIL_START: '1' });
    ok(/^capture failed: stub store unavailable$/m.test(r.err), `prints "capture failed: <message>" (got ${JSON.stringify(r.err)})`);
    ok(r.code === 1, `exit code 1 when it cannot start (got ${r.code})`);
  });

  await section('CLI --budget-seconds', async () => {
    const r = cli(['--budget-seconds=0'], { CAPTURE_STUB_SYMBOLS: 'AAA,BBB' });
    ok(/^capture: 0 done, 0 failed, 0 period\(s\) written, resume point saved$/m.test(r.out), `--budget-seconds=0 stops at once with a resume point (got ${JSON.stringify(r.out)})`);
  });

  await section('CLI --symbol captures one stock', async () => {
    const r = cli(['--symbol=bbb'], { CAPTURE_STUB_SYMBOLS: 'AAA,BBB' });
    ok(/^capture: 1 done, 0 failed, 2 period\(s\) written, resume point none$/m.test(r.out), `--symbol=bbb captures only BBB, upper-cased (got ${JSON.stringify(r.out)} ${JSON.stringify(r.err)})`);
    ok(r.code === 0, `exit code 0 (got ${r.code})`);
    ok(r.written.some((w) => /^periods\.put BBB /.test(w)) && !r.written.some((w) => /^periods\.put AAA /.test(w)), 'only BBB periods are written');
    ok(r.written.includes('put capture:runs') && r.written.includes('put capture:log'), 'the Run_Record and the activity log are written');
    ok(!r.written.includes('put capture:resume'), 'no resume point is saved for a one-stock run');
    const bad = cli(['--symbol=BAD'], { CAPTURE_STUB_SYMBOLS: 'AAA', CAPTURE_STUB_BAD: 'BAD' });
    ok(bad.code === 1 && /^capture: 0 done, 1 failed/m.test(bad.out), `a failing stock exits 1 (got ${bad.code} ${JSON.stringify(bad.out)})`);
  });
  await section('CLI --symbol rejects an invalid symbol', async () => {
    const r = cli(['--symbol=a b!'], { CAPTURE_STUB_SYMBOLS: 'AAA' });
    ok(/^capture failed: invalid symbol/m.test(r.err) && r.code === 1, `invalid symbol prints "capture failed: invalid symbol" and exits 1 (got ${r.code} ${JSON.stringify(r.err)})`);
    ok(!r.written.some((w) => w.startsWith('periods.put') || w === 'put capture:runs'), 'nothing is captured or recorded');
    const empty = cli(['--symbol='], { CAPTURE_STUB_SYMBOLS: 'AAA' });
    ok(empty.code === 1 && /invalid symbol/.test(empty.err), 'an empty --symbol value is rejected');
  });
  await section('CLI --list writes nothing', async () => {
    const r = cli(['--list'], { CAPTURE_STUB_SYMBOLS: 'AAA,BBB' });
    ok(r.out.split(/\r?\n/).filter(Boolean).join(',') === 'AAA,BBB', `--list prints the Tracked_List (got ${JSON.stringify(r.out)})`);
    ok(r.code === 0, `--list exits 0 (got ${r.code})`);
    ok(r.written.length === 0, `--list writes to no table, status records included (got ${JSON.stringify(r.written)})`);
  });
}

// Step progress, per-stock results and log events (admin-console task 13.1; Requirements 18.1-18.3, 18.5, 19.1, 19.2, 19.4, 20.1, 25.5).
// **Validates: Requirements 18.1, 18.2, 18.3, 18.5, 19.1, 19.2, 19.4, 20.1, 25.5**
{
  const capMod = require('../lib/capture.js');
  const { captureSymbol, CAPTURE_STEPS, createProgressThrottle } = capMod;
  const tsFixture = {
    TotalRevenue: {
      annual: [{ date: '2024-09-30', value: 100 }, { date: '2025-09-30', value: 120 }],
      quarterly: [{ date: '2025-06-30', value: 28 }, { date: '2025-09-30', value: 32 }]
    }
  };
  const withExchange = (ts = tsFixture) => ({ timeseries: structuredClone(ts), chart: { meta: { fullExchangeName: 'SET' } } });
  const clock = (start = 1_000_000, step = 5) => { let t = start; return () => (t += step); };
  const section = async (name, fn) => { try { await fn(); } catch (e) { ok(false, `${name}: threw ${e.message}`); } };
  const MAX_NOTE = 200;

  await section('exports', async () => {
    ok(Array.isArray(CAPTURE_STEPS) && CAPTURE_STEPS.join() === 'fetching,peers,splitting,scoring,merging,writing', 'CAPTURE_STEPS lists the six steps in order');
    ok(typeof createProgressThrottle === 'function', 'createProgressThrottle is exported');
  });

  await section('onStep order', async () => {
    const store = fakeStore();
    const steps = [];
    await captureSymbol({ symbol: 'AAA', store, buildFull: async () => withExchange(), now: clock(), logger: quiet, onStep: (s, info) => steps.push([s, info]) });
    ok(steps.map((s) => s[0]).join() === 'fetching,peers,splitting,scoring,scoring,scoring,scoring,merging,writing', `steps run in order (got ${steps.map((s) => s[0]).join()})`);
    const scoring = steps.filter((s) => s[0] === 'scoring').map((s) => s[1]);
    ok(scoring.length === 4 && scoring.every((i, n) => i && i.periodIndex === n + 1 && i.periodTotal === 4 && typeof i.periodName === 'string' && i.periodName), 'scoring is called once per period with periodIndex, periodTotal and periodName');
    // A symbol with no periods stops after fetching.
    const none = [];
    await captureSymbol({ symbol: 'EMPTY', store, buildFull: async () => ({ timeseries: {} }), now: clock(), logger: quiet, onStep: (s) => none.push(s) });
    ok(none.join() === 'fetching', `a symbol with no periods only reports fetching (got ${none.join()})`);
  });

  await section('onStep omitted changes nothing', async () => {
    const a = fakeStore();
    const b = fakeStore();
    const ra = await captureSymbol({ symbol: 'AAA', store: a, buildFull: async () => withExchange(), now: clock(), logger: quiet });
    const rb = await captureSymbol({ symbol: 'AAA', store: b, buildFull: async () => withExchange(), now: clock(), logger: quiet, onStep() {}, onLog() {} });
    ok(ra.periods === rb.periods && ra.written === rb.written, 'same counts with and without callbacks');
    ok(JSON.stringify(await a.periods.list('AAA')) === JSON.stringify(await b.periods.list('AAA')), 'same saved records with and without callbacks');
  });

  await section('Stock_Result shape and counts', async () => {
    const store = fakeStore();
    const run = (build, opts = {}) => runCapture({ store, buildFull: build, symbols: ['KBANK.BK', 'NVDA'], timeBudgetMs: Number.MAX_SAFE_INTEGER, now: clock(), logger: quiet, ...opts });
    const r1 = await run(async () => withExchange());
    ok(Array.isArray(r1.results) && r1.results.length === 2, 'runCapture returns one Stock_Result per symbol');
    const k = r1.results[0];
    const keys = ['symbol', 'market', 'exchange', 'status', 'ms', 'periodsFound', 'added', 'revised', 'rescored', 'unchanged', 'note'];
    ok(keys.every((f) => f in k), `Stock_Result has ${keys.join(', ')}`);
    ok(k.symbol === 'KBANK.BK' && k.market === 'TH' && r1.results[1].market === 'US', 'market is TH for .BK and US for no suffix');
    ok(k.exchange === 'SET' && k.status === 'ok' && typeof k.ms === 'number' && k.note === '', 'ok result has exchange, status, ms and an empty note');
    ok(k.periodsFound === 4 && k.added === 4 && k.revised === 0 && k.rescored === 0 && k.unchanged === 0, 'first run: all periods are added');
    const r2 = await run(async () => withExchange());
    ok(r2.results.every((s) => s.unchanged === 4 && s.added === 0 && s.revised === 0 && s.rescored === 0), 'second run on unchanged data: all periods unchanged');
    const revised = structuredClone(tsFixture);
    revised.TotalRevenue.annual[1].value = 130;
    const r3 = await run(async () => withExchange(revised));
    const s3 = r3.results[0];
    ok(s3.revised === 1 && s3.added === 0, `a changed reported value counts as revised (got revised ${s3.revised})`);
    ok(s3.added + s3.revised + s3.rescored + s3.unchanged === s3.periodsFound, 'ok counts sum to periodsFound');
    ok(r3.results.length === 2 && r3.written >= 2, 'results sit next to the existing counters');
    const noExchange = await run(async () => ({ timeseries: structuredClone(tsFixture) }));
    ok(noExchange.results[0].exchange === null, 'exchange is null when the quote has none');
  });

  await section('failed and not-reached', async () => {
    const store = fakeStore();
    const build = async (s) => { if (s === 'BAD') throw new Error('y'.repeat(500)); return withExchange(); };
    const r = await runCapture({ store, buildFull: build, symbols: ['AAA', 'BAD', 'CCC'], timeBudgetMs: Number.MAX_SAFE_INTEGER, now: clock(), logger: quiet });
    const bad = r.results[1];
    ok(bad.status === 'failed' && bad.note.length > 0 && bad.note.length <= MAX_NOTE, `failed note is at most ${MAX_NOTE} characters (got ${bad.note.length})`);
    ok(bad.periodsFound === 0 && bad.added === 0 && bad.revised === 0 && bad.rescored === 0 && bad.unchanged === 0, 'failed result has zero counts');
    ok(r.results[0].status === 'ok' && r.results[2].status === 'ok', 'other symbols are unaffected');
    // Budget of 0 ms stops before the first symbol: every symbol is not-reached.
    const s2 = fakeStore();
    const r2 = await runCapture({ store: s2, buildFull: build, symbols: ['AAA', 'BBB', 'CCC'], timeBudgetMs: 0, now: clock(), logger: quiet });
    ok(r2.results.length === 3 && r2.results.every((s) => s.status === 'not-reached' && s.ms === null && s.periodsFound === 0 && s.note === ''), 'symbols after a budget stop are not-reached with ms null');
    ok(r2.results.map((s) => s.symbol).join() === 'AAA,BBB,CCC', 'not-reached entries keep the Tracked_List order');
    // Budget stop mid-list: done first, rest not-reached.
    let t = 1000;
    const r3 = await runCapture({ store: fakeStore(), buildFull: async () => { t += 10; return withExchange(); }, symbols: ['A', 'B', 'C', 'D'], timeBudgetMs: 15, now: () => t, logger: quiet });
    ok(r3.results.map((s) => s.status).join() === 'ok,ok,not-reached,not-reached', `mid-list budget stop (got ${r3.results.map((s) => s.status).join()})`);
  });

  await section('onLog', async () => {
    const store = fakeStore();
    const events = [];
    await runCapture({ store, buildFull: async () => withExchange(), symbols: ['AAA'], timeBudgetMs: Number.MAX_SAFE_INTEGER, now: clock(), logger: quiet, onLog: (e) => events.push(e) });
    const bySteps = (s) => events.filter((e) => e.step === s).length;
    ok(bySteps('fetching') === 1 && bySteps('peers') === 1 && bySteps('splitting') === 1 && bySteps('merging') === 1 && bySteps('writing') === 1, 'one log event per step');
    ok(bySteps('scoring') === 4, 'one scoring log event per period');
    ok(events.filter((e) => e.step === 'done').length === 1, 'one log event per stock result');
    ok(events.every((e) => e.symbol === 'AAA' && typeof e.detail === 'string' && e.detail.length > 0 && e.detail.length <= 200), 'every event has the symbol and a plain detail of at most 200 characters');
    ok(/fetched 2 FY \+ 2 Q/.test(events.find((e) => e.step === 'fetching').detail), `fetching detail reads "fetched 2 FY + 2 Q ..." (got ${events.find((e) => e.step === 'fetching').detail})`);
    const failEvents = [];
    await runCapture({ store: fakeStore(), buildFull: async () => { throw new Error('Yahoo returned 429'); }, symbols: ['BAD'], timeBudgetMs: Number.MAX_SAFE_INTEGER, now: clock(), logger: quiet, onLog: (e) => failEvents.push(e) });
    ok(failEvents.some((e) => e.step === 'failed' && /429/.test(e.detail)), 'a failed stock logs a failed event with the message');
  });

  await section('throwing callbacks never change the counts', async () => {
    const base = await runCapture({ store: fakeStore(), buildFull: async () => withExchange(), symbols: ['AAA', 'BBB'], timeBudgetMs: Number.MAX_SAFE_INTEGER, now: clock(), logger: quiet });
    const errors = [];
    const logger = { ...quiet, error: (m) => errors.push(String(m)) };
    const hostile = await runCapture({ store: fakeStore(), buildFull: async () => withExchange(), symbols: ['AAA', 'BBB'], timeBudgetMs: Number.MAX_SAFE_INTEGER, now: clock(), logger, onStep() { throw new Error('step boom'); }, onLog() { throw new Error('log boom'); } });
    ok(hostile.done === base.done && hostile.failed === base.failed && hostile.written === base.written, 'done, failed and written are unchanged');
    ok(errors.some((m) => /step boom/.test(m)) && errors.some((m) => /log boom/.test(m)), 'callback failures are logged as messages');
  });

  await section('Property 21 throttle', async () => {
    // Fake clock: a sequence of (step key, ms since the previous event). Returns the written events.
    const simulate = (events) => {
      let t = 5_000;
      const th = createProgressThrottle({ now: () => t });
      const out = [];
      for (const [key, dt] of events) { t += dt; if (th.shouldWrite(key)) out.push([key, t]); }
      return out;
    };
    const ev = fc.array(fc.tuple(fc.constantFrom('fetching', 'peers', 'splitting', 'scoring:1', 'scoring:2', 'merging', 'writing'), fc.integer({ min: 0, max: 1500 })), { maxLength: 60 });
    try {
      fc.assert(fc.property(ev, (events) => {
        // the same step is written at most once per second
        const written = simulate(events);
        for (let i = 1; i < written.length; i++) if (written[i][0] === written[i - 1][0] && written[i][1] - written[i - 1][1] < 1000) return false;
        // a step change always writes
        let t = 5_000;
        const th = createProgressThrottle({ now: () => t });
        let lastKey = null;
        for (const [key, dt] of events) {
          t += dt;
          const w = th.shouldWrite(key);
          if (key !== lastKey && !w) return false;
          lastKey = key;
        }
        return true;
      }), { numRuns: 200 });
      ok(true, 'Property 21: unchanged step writes at most once per second, a step change always writes');
    } catch (e) { ok(false, `Property 21 failed: ${String(e.message).split('\n')[0]}`); }
    const w = simulate([['scoring:1', 0], ['scoring:1', 400], ['scoring:1', 400], ['scoring:1', 300], ['scoring:2', 10]]);
    ok(w.length === 3 && w[0][0] === 'scoring:1' && w[1][0] === 'scoring:1' && w[2][0] === 'scoring:2', `example: 1 s window for the same step, immediate write on change (got ${w.length} writes)`);
  });

  await section('Property 22 result consistency', async () => {
    const arb = fc.record({
      symbols: fc.uniqueArray(fc.stringMatching(/^[A-Z]{1,4}$/), { minLength: 1, maxLength: 8 }),
      bad: fc.array(fc.nat({ max: 7 }), { maxLength: 4 }),
      budget: fc.integer({ min: 0, max: 100 }),
      revise: fc.boolean()
    });
    try {
      await fc.assert(fc.asyncProperty(arb, async ({ symbols, bad, budget, revise }) => {
        const badSet = new Set(bad.map((i) => symbols[i % symbols.length]));
        const store = fakeStore();
        let t = 1000;
        const mk = (v) => { const ts = structuredClone(tsFixture); ts.TotalRevenue.annual[1].value = v; return ts; };
        const build = (v) => async (s) => { t += 10; if (badSet.has(s)) throw new Error('z'.repeat(300)); return withExchange(mk(v)); };
        await runCapture({ store, buildFull: build(120), symbols, timeBudgetMs: Number.MAX_SAFE_INTEGER, now: () => t, logger: quiet });
        const r = await runCapture({ store, buildFull: build(revise ? 130 : 120), symbols, timeBudgetMs: budget, now: () => t, logger: quiet });
        if (r.results.length !== symbols.length) return false;
        return r.results.every((s, i) => {
          if (s.symbol !== symbols[i]) return false;
          const sum = s.added + s.revised + s.rescored + s.unchanged;
          if (s.status === 'ok') return sum === s.periodsFound && s.note === '' && typeof s.ms === 'number';
          if (s.status === 'failed') return sum === 0 && s.periodsFound === 0 && s.note.length > 0 && s.note.length <= MAX_NOTE;
          return s.status === 'not-reached' && sum === 0 && s.periodsFound === 0 && s.ms === null && s.note === '';
        }) && r.results.filter((s) => s.status === 'ok').length === r.done && r.results.filter((s) => s.status === 'failed').length === r.failed;
      }), { numRuns: 100 });
      ok(true, 'Property 22: Stock_Result counts are internally consistent with its status');
    } catch (e) { ok(false, `Property 22 failed: ${String(e.message).split('\n')[0]}`); }
  });
}
if (fail) { console.log(`${fail} failure(s)`); process.exit(1); }
console.log('capture-check OK');
