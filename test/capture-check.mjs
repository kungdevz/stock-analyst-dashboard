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
    ok(keys === 'done,endedAt,failed,failures,resumePointRemains,startedAt,written', `run returns the runCapture result shape (got ${keys})`);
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

  await section('CLI --list writes nothing', async () => {
    const r = cli(['--list'], { CAPTURE_STUB_SYMBOLS: 'AAA,BBB' });
    ok(r.out.split(/\r?\n/).filter(Boolean).join(',') === 'AAA,BBB', `--list prints the Tracked_List (got ${JSON.stringify(r.out)})`);
    ok(r.code === 0, `--list exits 0 (got ${r.code})`);
    ok(r.written.length === 0, `--list writes to no table, status records included (got ${JSON.stringify(r.written)})`);
  });
}

if (fail) { console.log(`${fail} failure(s)`); process.exit(1); }
console.log('capture-check OK');
