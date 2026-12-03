// Capture_Job status properties (offline, pure logic, in-memory fake store, no AWS calls).
import { createRequire } from 'node:module';
import fc from 'fast-check';
const require = createRequire(import.meta.url);
const { summarisePeriods } = require('../lib/capture-job.js');

let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };
const runProp = (name, prop) => {
  try { fc.assert(prop, { numRuns: 200 }); } catch (e) { ok(false, `${name}: ${String(e.message).split('\n')[0]}`); }
};

const DAY = 86400000;
const BASE = Date.UTC(2015, 0, 1);
const iso = (n) => new Date(BASE + n * 3600000).toISOString();
const stamp = fc.option(fc.integer({ min: 0, max: 200000 }).map(iso), { nil: undefined });

// Random Period_Records with unique periodEnd values, a random kind and random stamp combinations.
const records = fc.uniqueArray(fc.integer({ min: 0, max: 5000 }), { minLength: 0, maxLength: 30 }).chain((days) =>
  fc.tuple(...days.map((d) => fc.record({
    kind: fc.constantFrom('annual', 'quarterly'),
    capturedAt: stamp, revisedAt: stamp, scoredAt: stamp
  }).map((r) => {
    const periodEnd = new Date(BASE + d * DAY).toISOString().slice(0, 10);
    const out = { ...r, periodEnd, period: `P-${periodEnd}` };
    for (const k of ['capturedAt', 'revisedAt', 'scoredAt']) if (out[k] === undefined) delete out[k];
    return out;
  }))));

// In-memory fake store: only the period list the job reads.
const fakeStore = (recs) => ({ periods: { list: async () => recs } });

// Feature: admin-console, Property 10: Saved-period counts match the Period_Table
// **Validates: Requirements 4.1, 4.3**
{
  const prop = fc.asyncProperty(records, async (recs) => {
    const s = summarisePeriods(await fakeStore(recs).periods.list('X'));
    const annual = recs.filter((r) => r.kind === 'annual').length;
    const quarterly = recs.filter((r) => r.kind === 'quarterly').length;
    let latest = null;
    for (const r of recs) if (latest === null || r.periodEnd > latest.periodEnd) latest = r;
    return s.fiscalYearCount === annual && s.quarterCount === quarterly
      && s.latestPeriod === (latest ? latest.period : null);
  });
  try { await fc.assert(prop, { numRuns: 200 }); } catch (e) { ok(false, `Property 10: ${String(e.message).split('\n')[0]}`); }
  ok(JSON.stringify(summarisePeriods([])) === JSON.stringify({ fiscalYearCount: 0, quarterCount: 0, latestPeriod: null, lastCapture: null }), 'Property 10: no records gives zeros and null');
  console.log('Property 10 done');
}

// Feature: admin-console, Property 11: Last-capture date is the maximum of the three stamps
// **Validates: Requirements 7.3**
{
  const prop = fc.asyncProperty(records, async (recs) => {
    const s = summarisePeriods(await fakeStore(recs).periods.list('X'));
    const all = recs.flatMap((r) => [r.capturedAt, r.revisedAt, r.scoredAt]).filter(Boolean);
    const expected = all.length ? all.reduce((a, b) => (b > a ? b : a)) : null;
    return s.lastCapture === expected;
  });
  try { await fc.assert(prop, { numRuns: 200 }); } catch (e) { ok(false, `Property 11: ${String(e.message).split('\n')[0]}`); }
  ok(summarisePeriods([]).lastCapture === null, 'Property 11: null with no records');
  ok(summarisePeriods([{ kind: 'annual', periodEnd: '2020-12-31', period: 'FY2020' }]).lastCapture === null, 'Property 11: null when a record has no stamps');
  console.log('Property 11 done');
}

// Capture job: step fields, results, Exchange, activity log and one-stock runs (admin-console task 14.1).
// **Validates: Requirements 18.2, 18.4, 18.5, 19.3, 19.4, 19.5, 19.6, 20.2, 20.3, 20.4, 20.5, 20.10, 21.2, 21.3, 21.8, 23.4, 23.7, 23.8, 25.6**
{
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const apiFile = path.join(root, 'lib', 'api.js');
  const origApi = require.cache[apiFile];
  const quiet = { error() {}, log() {}, warn() {}, info() {} };
  const section = async (name, fn) => { try { await fn(); } catch (e) { ok(false, `${name}: threw ${e.message}`); } };
  const PROGRESS = 'capture:progress';
  const RUNS = 'capture:runs';
  const LOG = 'capture:log';
  const ts = { TotalRevenue: { annual: [{ date: '2024-09-30', value: 100 }, { date: '2025-09-30', value: 120 }], quarterly: [{ date: '2025-06-30', value: 28 }, { date: '2025-09-30', value: 32 }] } };
  // Stub Yahoo: counts calls; the exchange comes from the symbol prefix so each rule is covered.
  const calls = [];
  const stubFull = (symbol) => {
    calls.push(symbol);
    if (symbol.startsWith('BAD')) return { status: 500, body: { error: `stub failure for ${symbol}` } };
    const chart = symbol.startsWith('FX') ? { meta: { fullExchangeName: 'SET', exchangeName: 'SET2' } }
      : symbol.startsWith('EX') ? { meta: { exchangeName: 'NMS' } } : { meta: {} };
    return { status: 200, body: { symbol, chart, summary: { assetProfile: {} }, timeseries: symbol.startsWith('EMPTY') ? {} : structuredClone(ts) } };
  };
  require.cache[apiFile] = { id: apiFile, filename: apiFile, loaded: true, exports: { createApi: () => ({ sectorPeers: async () => [], full: async (s) => stubFull(s) }) }, children: [], paths: [] };
  delete require.cache[path.join(root, 'lib', 'capture-job.js')];
  const { createCaptureJob } = require('../lib/capture-job.js');
  // In-memory store that records every put (key, value copy, ttl) and can fail chosen keys.
  const makeStore = (watch = ['AAA', 'BBB']) => {
    const blobs = new Map();
    const periods = new Map();
    const puts = [];
    const failKeys = new Set();
    let userReads = 0;
    return {
      blobs, puts, failKeys,
      get userReads() { return userReads; },
      users: { list: async () => { userReads++; return [{ watchlist: watch }]; } },
      get: async (key) => (blobs.has(key) ? blobs.get(key) : null),
      put: async (key, value, ttl) => {
        puts.push({ key, value: structuredClone(value), ttl });
        if (failKeys.has(key)) throw new Error(`stub write failure for ${key}`);
        blobs.set(key, value);
      },
      periods: {
        get: async (s, p) => periods.get(`${s}|${p}`) || null,
        put: async (s, p, rec) => { periods.set(`${s}|${p}`, rec); },
        list: async (s) => [...periods].filter(([k]) => k.startsWith(`${s}|`)).map(([, v]) => v)
      }
    };
  };

  await section('Progress_Record step fields', async () => {
    const store = makeStore(['KBANK.BK', 'NVDA']);
    const job = createCaptureJob({ store, logger: quiet });
    await job.run({ source: 'server', startedBy: 'a@b.c', timeBudgetMs: 60000 });
    const writes = store.puts.filter((p) => p.key === PROGRESS && p.value);
    const steps = writes.filter((p) => p.value.step);
    ok(steps.length > 0, 'step fields are written into capture:progress');
    const need = ['step', 'stepStartedAt', 'market', 'exchange', 'periodIndex', 'periodTotal', 'periodName', 'okCount', 'failedCount', 'writtenCount', 'budgetLeftMs'];
    ok(steps.every((p) => need.every((k) => k in p.value)), `every step record has ${need.join(', ')}`);
    ok(steps.every((p) => ['index', 'total', 'symbol', 'source', 'startedAt', 'heartbeatAt'].every((k) => k in p.value)), 'the step record keeps the position, source and heartbeat fields');
    const seen = [...new Set(steps.map((p) => p.value.step))];
    ok(['fetching', 'peers', 'splitting', 'scoring', 'merging', 'writing'].every((s) => seen.includes(s)), `all six steps were written (got ${seen.join()})`);
    const sc = steps.find((p) => p.value.step === 'scoring');
    ok(sc && sc.value.periodTotal === 4 && sc.value.periodIndex >= 1 && typeof sc.value.periodName === 'string', 'a scoring record holds the period position and name');
    const second = steps.filter((p) => p.value.symbol === 'NVDA');
    ok(second.length > 0 && second.every((p) => p.value.okCount === 1 && p.value.failedCount === 0 && p.value.writtenCount === 4), 'counts so far cover the stocks finished before the current one');
    ok(second.some((p) => p.value.market === 'US') && steps.some((p) => p.value.market === 'TH'), 'market is TH for .BK and US without a suffix');
    ok(steps.every((p) => typeof p.value.budgetLeftMs === 'number' && p.value.budgetLeftMs >= 0 && p.value.budgetLeftMs <= 60000), 'budgetLeftMs is a number within the budget');
    ok(steps.some((p) => p.value.step === 'scoring' && p.value.stepStartedAt <= p.value.heartbeatAt), 'stepStartedAt is not after the heartbeat');
    ok(store.blobs.get(PROGRESS) === null, 'a late step write never brings back capture:progress after the run ends');
    const last = store.puts.filter((p) => p.key === PROGRESS).at(-1);
    ok(last && last.value === null, 'the last write to capture:progress is the clear');
  });

  await section('failing progress write', async () => {
    const base = await createCaptureJob({ store: makeStore(), logger: quiet }).run({ timeBudgetMs: 60000 });
    const store = makeStore();
    store.failKeys.add(PROGRESS);
    const logs = [];
    const r = await createCaptureJob({ store, logger: { ...quiet, error: (m) => logs.push(String(m)) } }).run({ timeBudgetMs: 60000 });
    ok(r.done === base.done && r.failed === base.failed && r.written === base.written, 'a failing progress write leaves done, failed and written unchanged');
    ok(logs.some((m) => /progress/i.test(m) && /stub write failure/.test(m)), 'the failure is logged with its message');
  });

  await section('Exchange', async () => {
    const store = makeStore(['FXA', 'EXB', 'PLAIN']);
    calls.length = 0;
    const r = await createCaptureJob({ store, logger: quiet }).run({ timeBudgetMs: 60000, symbols: ['FXA', 'EXB', 'PLAIN'] });
    const by = new Map(r.results.map((s) => [s.symbol, s]));
    ok(by.get('FXA').exchange === 'SET', 'Exchange is fullExchangeName when present');
    ok(by.get('EXB').exchange === 'NMS', 'Exchange falls back to exchangeName');
    ok(by.get('PLAIN').exchange === null, 'Exchange is null when the quote has none');
    ok(calls.length === 3 && new Set(calls).size === 3, `exactly one Yahoo call per stock, none extra for the exchange (got ${calls.join()})`);
    const rec = (await store.periods.list('FXA'))[0];
    ok(rec && rec.exchange === 'SET', 'saved Period_Records carry the exchange');
    const none = (await store.periods.list('PLAIN'))[0];
    ok(none && (none.exchange === null || none.exchange === undefined), 'a Period_Record has no exchange when the quote has none');
  });

  await section('Run_Record results, cap and history', async () => {
    const store = makeStore(['AAA']);
    const job = createCaptureJob({ store, logger: quiet });
    await job.run({ timeBudgetMs: 60000 });
    const rec = store.blobs.get(RUNS)[0];
    ok(Array.isArray(rec.results) && rec.results.length === 1 && rec.results.every((s) => s.status === 'ok'), 'the Run_Record holds a results list');
    ok(rec.results.every((s) => s.note.length <= 200), 'notes are at most 200 characters');
    ok(!('symbol' in rec) || rec.symbol == null, 'a full run has no symbol field');
  });

  await section('Property 23 cap and bounded history', async () => {
    const { runCapture } = require('../lib/capture.js');
    let t = 1000;
    const prop = fc.asyncProperty(fc.integer({ min: 0, max: 700 }), fc.integer({ min: 1, max: 30 }), async (n, runs) => {
      const store = makeStore();
      const symbols = Array.from({ length: n }, (_, i) => `S${i}`);
      for (let i = 0; i < runs; i++) await runCapture({ store, buildFull: async () => ({ timeseries: {} }), symbols, timeBudgetMs: Number.MAX_SAFE_INTEGER, now: () => (t += 1), logger: quiet });
      const stored = store.blobs.get(RUNS);
      return stored.length === Math.min(runs, 20) && stored.every((r) => Array.isArray(r.results) && r.results.length === Math.min(n, 500) && r.results.every((s, i) => s.symbol === `S${i}`))
        && stored.every((r, i) => i === 0 || stored[i - 1].endedAt >= r.endedAt);
    });
    try { await fc.assert(prop, { numRuns: 15 }); ok(true, 'Property 23: results capped at 500 and history at 20, newest first'); } catch (e) { ok(false, `Property 23 failed: ${String(e.message).split('\n')[0]}`); }
  });

  await section('Activity_Log', async () => {
    const store = makeStore(['OLD1']);
    store.blobs.set(LOG, [{ at: 1, symbol: 'OLD', market: 'US', step: 'Old', detail: 'previous run' }]);
    const symbols = Array.from({ length: 120 }, (_, i) => `EMPTY${i}`);
    store.users.list = async () => [{ watchlist: symbols }];
    let atStart = null;
    const origFull = stubFull;
    const job = createCaptureJob({ store, logger: quiet });
    const p = job.run({ timeBudgetMs: 600000, onProgress: (i) => { if (i === 0 && atStart === null) atStart = structuredClone(store.blobs.get(LOG)); } });
    await p;
    void origFull;
    ok(Array.isArray(atStart) && atStart.length === 0, 'capture:log is emptied when a run starts');
    const log = store.blobs.get(LOG);
    ok(Array.isArray(log) && log.length === 200, `capture:log holds at most the newest 200 events (got ${Array.isArray(log) ? log.length : log})`);
    ok(log.every((e) => typeof e.at === 'number' && e.symbol && e.market && e.step && typeof e.detail === 'string' && e.detail.length <= 200), 'every event has at, symbol, market, step and a detail of at most 200 characters');
    ok(log[0].symbol === 'EMPTY119' && log[0].step === 'Wrote', `events are newest first (got ${log[0].symbol} ${log[0].step})`);
    ok(log.every((e, i) => i === 0 || log[i - 1].at >= e.at), 'event times never increase down the list');
    const logPuts = store.puts.filter((q) => q.key === LOG);
    ok(logPuts.length >= 2 && logPuts.every((q) => typeof q.ttl === 'number' && q.ttl > 0 && q.ttl <= 86400), 'every capture:log write has a TTL of at most one day');
    ok(logPuts.every((q) => q.value.length <= 200), 'no write holds more than 200 events');
    // A failing log write does not stop the run.
    const bad = makeStore(['AAA', 'BBB']);
    bad.failKeys.add(LOG);
    const errs = [];
    const r = await createCaptureJob({ store: bad, logger: { ...quiet, error: (m) => errs.push(String(m)) } }).run({ timeBudgetMs: 60000 });
    ok(r.done === 2 && r.written === 8, 'a failing log write does not stop or change the run');
    ok(errs.some((m) => /log/i.test(m) && /stub write failure/.test(m)), 'the log failure is logged with its message');
    // A failed stock shows the message.
    const f = makeStore(['BADX']);
    await createCaptureJob({ store: f, logger: quiet }).run({ timeBudgetMs: 60000 });
    const fl = f.blobs.get(LOG);
    ok(fl.some((e) => e.step === 'Failed' && /stub failure for BADX/.test(e.detail)), 'a failed stock logs "failed: <message>"');
  });

  await section('Property 24 ring buffer', async () => {
    const prop = fc.asyncProperty(fc.integer({ min: 1, max: 260 }), async (n) => {
      const store = makeStore();
      const symbols = Array.from({ length: n }, (_, i) => `EMPTY${i}`);
      store.users.list = async () => [{ watchlist: symbols }];
      await createCaptureJob({ store, logger: quiet }).run({ timeBudgetMs: 600000 });
      const log = store.blobs.get(LOG);
      // each stock emits 2 events (fetched, wrote), so the buffer keeps min(2n, 200), newest first
      return log.length === Math.min(2 * n, 200) && log[0].symbol === `EMPTY${n - 1}` && log[0].step === 'Wrote';
    });
    try { await fc.assert(prop, { numRuns: 12 }); ok(true, 'Property 24: Activity_Log is a bounded, newest-first ring buffer'); } catch (e) { ok(false, `Property 24 failed: ${String(e.message).split('\n')[0]}`); }
  });

  await section('one-stock run', async () => {
    const store = makeStore(['AAA', 'BBB']);
    const job = createCaptureJob({ store, logger: quiet });
    calls.length = 0;
    const before = store.userReads;
    const r = await job.run({ source: 'server', startedBy: 'admin@example.com', symbols: ['AAA'], timeBudgetMs: Infinity });
    ok(r.done === 1 && r.failed === 0 && r.written === 4 && r.results.length === 1 && r.results[0].symbol === 'AAA', 'run({ symbols: [s] }) captures only that symbol');
    ok((await store.periods.list('BBB')).length === 0, 'no other symbol is written');
    ok(store.userReads === before, 'the Tracked_List is not built for a one-stock run');
    ok(calls.length === 1 && calls[0] === 'AAA', `one Yahoo call for the one stock (got ${calls.join()})`);
    const rec = store.blobs.get(RUNS)[0];
    ok(rec.symbol === 'AAA' && rec.source === 'server' && rec.startedBy === 'admin@example.com' && rec.results.length === 1, 'the Run_Record holds symbol, source server, startedBy and one result');
    ok(!r.resumePointRemains && store.blobs.get('capture:resume') == null, 'Infinity means no time budget and no resume point');
    ok(store.blobs.get(LOG).length > 0 && store.blobs.get(PROGRESS) === null, 'a one-stock run writes the activity log and clears the progress record');
    const again = await job.run({ source: 'cli', symbols: ['BBB'], timeBudgetMs: Infinity });
    ok(again.done === 1 && store.blobs.get(RUNS)[0].startedBy === null, 'startedBy is only recorded for server runs');
  });

  await section('trackedList market, exchange and lastResult', async () => {
    const store = makeStore(['FXA.BK', 'BADZ', 'NEVER']);
    const job = createCaptureJob({ store, logger: quiet });
    const before = await job.trackedList({ withSources: true });
    ok(before.symbols.every((r) => 'market' in r && 'exchange' in r && 'lastResult' in r), 'rows carry market, exchange and lastResult');
    ok(before.symbols.every((r) => r.lastResult === null && r.exchange === null), 'before any run: no exchange and no last result');
    await job.run({ timeBudgetMs: 60000, symbols: ['FXA.BK', 'BADZ'] });
    const after = await job.trackedList({ withSources: true });
    const by = new Map(after.symbols.map((r) => [r.symbol, r]));
    ok(by.get('FXA.BK').market === 'TH' && by.get('BADZ').market === 'US', 'market follows the symbol suffix rule');
    ok(by.get('FXA.BK').exchange === 'SET', 'exchange comes from the saved data');
    ok(by.get('FXA.BK').lastResult === 'ok' && by.get('BADZ').lastResult === 'failed', 'lastResult is the status in the newest run that has results');
    ok(by.get('NEVER').lastResult === null, 'a stock absent from every run has lastResult null');
    const plain = await job.trackedList();
    ok(Array.isArray(plain) && plain.every((s) => typeof s === 'string'), 'trackedList() stays a plain array of symbols');
  });

  if (origApi) require.cache[apiFile] = origApi; else delete require.cache[apiFile];
}
if (fail) { console.log(`${fail} check(s) failed`); process.exit(1); }
console.log('capture-job-check: all passed');
