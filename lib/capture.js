// Capture_Job: saves Period_Records for the Tracked_List.
//
// Per symbol: fetch the statements, normalise them into periods, merge each period with the stored
// record, and write only new or changed records. A failure for one symbol is logged (symbol and
// error message only) and the run continues. A Periods_Table outage aborts the run.
// Time budget: no new symbol starts once it is used; the next symbol is saved as capture:resume.
// A saved resume point is continued and cleared when the list completes. Last-run status is always saved.
// Each Period is scored with computeMetrics(pastInput, { asOf }) (lib/period-scoring.js) and the
// Period_Record stores metrics, scores, method per score and Value_Source.
'use strict';

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { normalisePeriods, mergePeriod } = require('./sources/yahoo-periods');
const { scorePeriod } = require('./period-scoring');
const { marketOf } = require('./market');

// Marks an error from the store so it is not treated as a per-symbol Yahoo failure.
class StoreError extends Error {
  constructor(cause) {
    super(cause?.message || 'store error');
    this.name = 'StoreError';
    this.cause = cause;
  }
}

const viaStore = async (fn) => {
  try { return await fn(); }
  catch (e) { throw new StoreError(e); }
};

// Scoring inputs, loaded once per process: the scoring code (ESM) and the catalog.
let scoringDeps;
const loadScoring = () => (scoringDeps ||= import(pathToFileURL(path.join(__dirname, '..', 'src', 'metrics.js')).href).then((metricsModule) => ({
  metricsModule,
  catalog: JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'metrics-catalog.json'), 'utf8'))
})));

const CAPTURE_STEPS = ['fetching', 'peers', 'splitting', 'scoring', 'merging', 'writing'];
const MAX_NOTE_CHARS = 200;
const cut = (text, n = MAX_NOTE_CHARS) => String(text ?? '').slice(0, n);
// Exchange name from the quote data already fetched (no extra Yahoo call), else null.
const exchangeOf = (full) => {
  const meta = full?.chart?.meta || {};
  const price = full?.summary?.price || {};
  const pick = (v) => (v && typeof v === 'object' ? v.raw ?? v.fmt : v);
  const name = pick(meta.fullExchangeName) || pick(meta.exchangeName) || pick(price.fullExchangeName) || pick(price.exchangeName);
  return typeof name === 'string' && name.trim() ? name.trim() : null;
};
// Decides when a progress record is written: at once on a step change, else at most once per interval.
// key identifies the step (for example 'scoring:3' for the third period).
function createProgressThrottle({ now = Date.now, intervalMs = 1000 } = {}) {
  let lastKey = null;
  let lastAt = -Infinity;
  return {
    shouldWrite(key) {
      const t = now();
      if (key !== lastKey || t - lastAt >= intervalMs) { lastKey = key; lastAt = t; return true; }
      return false;
    }
  };
}
// Captures one symbol. Returns { periods, written, added, revised, rescored, unchanged, exchange }.
// peersOf(symbol, full): optional, returns the symbols of the Peer_Group. Peers' saved records for the
// same calendar period give the peer bands; with fewer than 5 values a metric uses the fixed rule.
// onStep(step, info) and onLog({ symbol, step, detail }): optional and never able to fail the capture.
// Steps: fetching, peers, splitting, scoring (once per period, info { periodIndex, periodTotal, periodName }),
// merging, writing. A symbol with no periods reports only fetching.
async function captureSymbol({ symbol, store, buildFull, now, peersOf, logger = console, onStep, onLog }) {
  const step = (name, info) => {
    if (!onStep) return;
    try { onStep(name, info); } catch (e) { logger.error(`capture onStep failed: ${e.message}`); }
  };
  const log = (name, detail) => {
    if (!onLog) return;
    try { onLog({ symbol, step: name, detail: cut(detail) }); } catch (e) { logger.error(`capture onLog failed: ${e.message}`); }
  };
  step('fetching');
  const full = await buildFull(symbol);
  const exchange = exchangeOf(full);
  const incoming = normalisePeriods(full?.timeseries || {});
  const counts = { periods: incoming.length, written: 0, added: 0, revised: 0, rescored: 0, unchanged: 0, exchange };
  const fy = incoming.filter((r) => r.kind === 'annual').length;
  const q = incoming.filter((r) => r.kind === 'quarterly').length;
  const items = new Set(incoming.flatMap((r) => Object.keys(r.raw || {}))).size;
  log('fetching', `fetched ${fy} FY + ${q} Q, ${items} line items`);
  if (!incoming.length) return counts;
  step('peers', { exchange });
  let peers = [];
  let deps = null;
  try {
    deps = await loadScoring();
    peers = peersOf ? ((await peersOf(symbol, full)) || []).filter((p) => p && p !== symbol) : [];
  } catch (e) {
    logger.error(`capture scoring unavailable for ${symbol}: ${e.message}`);
  }
  log('peers', `${peers.length} peers`);
  step('splitting', { exchange });
  const existingBy = new Map();
  for (const rec of incoming) existingBy.set(rec.period, await viaStore(() => store.periods.get(symbol, rec.period)));
  // Saved records overlaid with the fresh raw values: the input for scoring every Period.
  const saved = await viaStore(() => store.periods.list(symbol));
  const byPeriod = new Map((saved || []).map((r) => [r.period, r]));
  for (const rec of incoming) {
    const ex = byPeriod.get(rec.period);
    byPeriod.set(rec.period, { ...(ex || {}), ...rec, raw: { ...(ex?.raw || {}), ...rec.raw } });
  }
  const records = [...byPeriod.values()];
  log('splitting', `${incoming.length} periods (${fy} FY, ${q} Q)`);
  const scoredList = [];
  for (let i = 0; i < incoming.length; i++) {
    const rec = incoming[i];
    step('scoring', { periodIndex: i + 1, periodTotal: incoming.length, periodName: rec.period, exchange });
    log('scoring', `${rec.period} (${i + 1} of ${incoming.length})`);
    let scored = rec;
    if (deps) {
      try {
        const peerRecords = [];
        for (const p of peers) {
          const pr = await viaStore(() => store.periods.get(p, rec.period));
          if (pr) peerRecords.push(pr);
        }
        const s = scorePeriod({ base: full, records, period: rec.period, peerRecords, ...deps });
        if (s) scored = { ...rec, ...s };
      } catch (e) {
        if (e instanceof StoreError) throw e;
        logger.error(`capture scoring failed for ${symbol} ${rec.period}: ${e.message}`);
      }
    }
    scoredList.push(scored);
  }
  step('merging', { exchange });
  const toWrite = [];
  for (let i = 0; i < incoming.length; i++) {
    const rec = incoming[i];
    const existing = existingBy.get(rec.period);
    const at = now();
    const stamp = new Date(at).toISOString();
    const { record, changed } = mergePeriod(existing, scoredList[i], at);
    if (!existing) counts.added++;
    else if (!changed) { counts.unchanged++; continue; } // nothing to write
    else if (record.revisedAt === stamp) counts.revised++;
    else counts.rescored++;
    // The exchange is saved only with a record that is written anyway, so it never makes a period "changed".
    toWrite.push([rec.period, exchange ? { ...record, exchange } : record]);
  }
  log('merging', `${counts.added} added, ${counts.revised} revised, ${counts.rescored} re-scored, ${counts.unchanged} unchanged`);
  step('writing', { exchange });
  for (const [period, record] of toWrite) {
    await viaStore(() => store.periods.put(symbol, period, record));
    counts.written++;
  }
  log('writing', `wrote ${counts.written} periods`);
  return counts;
}const RESUME_KEY = 'capture:resume';
const LAST_RUN_KEY = 'capture:last-run';
const FOREVER_MS = Number.MAX_SAFE_INTEGER;
const DEFAULT_BUDGET_MS = 4 * 60 * 1000;

// Where to start in `symbols` given a saved resume point { symbol, index }.
// If the symbol has left the list, skip forward to the position it held (or the end of the list).
function startIndex(symbols, resume) {
  if (!resume || typeof resume.symbol !== 'string') return 0;
  const at = symbols.indexOf(resume.symbol);
  if (at >= 0) return at;
  return Number.isInteger(resume.index) && resume.index >= 0 ? Math.min(resume.index, symbols.length) : 0;
}

const RUNS_KEY = 'capture:runs';
const PROGRESS_KEY = 'capture:progress';
const PROGRESS_TTL_SECONDS = 3600;
const HEARTBEAT_STALE_MS = 180000;
const RUNS_TTL_SECONDS = 90 * 86400;
const MAX_RUNS = 20;
const MAX_FAILURES = 50;
const MAX_ERROR_CHARS = 200;
const MAX_RESULTS = 500;

// Status record writes never stop a capture: a failure is logged (message only) and ignored.
async function writeProgress(store, record, logger) {
  try { await store.put(PROGRESS_KEY, record, PROGRESS_TTL_SECONDS); }
  catch (e) { logger.error(`capture progress write failed: ${e.message}`); }
}

async function clearProgress(store, logger) {
  try { await store.put(PROGRESS_KEY, null, PROGRESS_TTL_SECONDS); }
  catch (e) { logger.error(`capture progress clear failed: ${e.message}`); }
}

async function prependRun(store, record, logger) {
  try {
    let runs = [];
    try {
      const cur = await store.get(RUNS_KEY, FOREVER_MS);
      if (Array.isArray(cur)) runs = cur;
    } catch (e) {
      logger.error(`capture runs read failed: ${e.message}`);
    }
    await store.put(RUNS_KEY, [record, ...runs].slice(0, MAX_RUNS), RUNS_TTL_SECONDS);
  } catch (e) {
    logger.error(`capture runs write failed: ${e.message}`);
  }
}

// symbols: the Tracked_List (array of symbols).
// onProgress(index, symbol, { startedAt, total, okCount, failedCount, writtenCount }): optional, called synchronously
//   before each symbol (after the time-budget check); the third argument holds the position data and counts so far.
// oneSymbol: set by a single-stock re-capture so the Run_Record names the symbol.
// source: 'cli' | 'server' | 'lambda'; startedBy (an email) is recorded only for 'server'.
// onStep(step, info) and onLog({ symbol, step, detail }): optional, passed to captureSymbol; a throwing callback is logged and ignored.
//   onStep may return a promise (a progress write); runCapture waits for it before its own progress writes, so a late
//   step write never overwrites the cleared record.
// Returns { done, failed, failures: [{ symbol, error }], results, written, resumePointRemains, startedAt, endedAt }.
// results has one Stock_Result per symbol this run covers, in list order (status ok, failed or not-reached).
async function runCapture({ store, buildFull, symbols = [], peersOf, timeBudgetMs = DEFAULT_BUDGET_MS, now = Date.now, logger = console, source = 'cli', startedBy = null, onProgress, onStep, onLog, oneSymbol = null }) {
  const startedAt = now();
  const result = { done: 0, failed: 0, failures: [], results: [], written: 0, resumePointRemains: false };
  const emptyResult = (symbol, status, extra = {}) => ({
    symbol, market: marketOf(symbol), exchange: null, status, ms: null,
    periodsFound: 0, added: 0, revised: 0, rescored: 0, unchanged: 0, note: '', ...extra
  });
  const logEvent = (symbol, step, detail) => {
    if (!onLog) return;
    try { onLog({ symbol, step, detail: cut(detail) }); } catch (e) { logger.error(`capture onLog failed: ${e.message}`); }
  };
  // Promises returned by onStep: settled before the next progress write and before the record is cleared.
  const pendingSteps = new Set();
  const settleSteps = async () => { if (pendingSteps.size) await Promise.allSettled([...pendingSteps]); };
  const stepHook = onStep && ((step, info) => {
    const r = onStep(step, info);
    if (r && typeof r.then === 'function') {
      const p = Promise.resolve(r).then(() => {}, (e) => logger.error(`capture onStep failed: ${e?.message}`));
      pendingSteps.add(p);
      p.then(() => pendingSteps.delete(p));
    }
  });
  let resumeSaved = false;
  let progressTouched = false;
  try {
    const resume = await viaStore(() => store.get(RESUME_KEY, FOREVER_MS)).catch((e) => { throw e.cause || e; });
    resumeSaved = !!resume;
    for (let i = startIndex(symbols, resume); i < symbols.length; i++) {
      const symbol = symbols[i];
      if (now() - startedAt >= timeBudgetMs) {
        await store.put(RESUME_KEY, { symbol, index: i, savedAt: now() });
        resumeSaved = true;
        result.resumePointRemains = true;
        for (let j = i; j < symbols.length; j++) result.results.push(emptyResult(symbols[j], 'not-reached'));
        break;
      }
      if (onProgress) {
        try { onProgress(i, symbol, { startedAt, total: symbols.length, okCount: result.done, failedCount: result.failed, writtenCount: result.written }); } catch (e) { logger.error(`capture onProgress failed: ${e.message}`); }
      }
      progressTouched = true;
      await settleSteps();
      await writeProgress(store, { startedAt, index: i, total: symbols.length, symbol, source, heartbeatAt: now() }, logger);
      const t0 = now();
      try {
        const r = await captureSymbol({ symbol, store, buildFull, now, peersOf, logger, onStep: stepHook, onLog });
        result.done++;
        result.written += r.written;
        result.results.push(emptyResult(symbol, 'ok', {
          exchange: r.exchange ?? null, ms: now() - t0, periodsFound: r.periods,
          added: r.added, revised: r.revised, rescored: r.rescored, unchanged: r.unchanged
        }));
        logEvent(symbol, 'done', `wrote ${r.written} periods (${r.added} added, ${r.revised} revised, ${r.rescored} re-scored), ${r.unchanged} unchanged`);
      } catch (e) {
        if (e instanceof StoreError) throw e.cause || e; // store outage: abort the run
        result.failed++;
        result.failures.push({ symbol, error: e.message });
        result.results.push(emptyResult(symbol, 'failed', { ms: now() - t0, note: cut(e.message) }));
        logEvent(symbol, 'failed', `failed: ${e.message}`);
        // result.failures stays complete for the caller; the stored Run_Record is bounded below.
        logger.error(`capture failed for ${symbol}: ${e.message}`);
      }
    }
    if (!result.resumePointRemains && resumeSaved) {
      await store.put(RESUME_KEY, null); // list completed: clear the resume point
      resumeSaved = false;
    }
    return result;
  } finally {
    result.startedAt = startedAt;
    result.endedAt = now();
    // An aborted run leaves any saved resume point in place.
    if (resumeSaved) result.resumePointRemains = true;
    try {
      await store.put(LAST_RUN_KEY, {
        startedAt: result.startedAt, endedAt: result.endedAt,
        done: result.done, failed: result.failed, resumePointRemains: result.resumePointRemains
      });
    } catch (e) {
      logger.error(`capture last-run status write failed: ${e.message}`);
    }
    await settleSteps();
    if (progressTouched) await clearProgress(store, logger);
    await prependRun(store, {
      startedAt: result.startedAt, endedAt: result.endedAt,
      done: result.done, failed: result.failed, written: result.written,
      resumePointRemains: result.resumePointRemains,
      source,
      startedBy: source === 'server' ? (startedBy || null) : null,
      ...(oneSymbol ? { symbol: oneSymbol } : {}),
      failures: result.failures.slice(0, MAX_FAILURES)
        .map((f) => ({ symbol: f.symbol, error: String(f.error ?? '').slice(0, MAX_ERROR_CHARS) })),
      results: result.results.slice(0, MAX_RESULTS)
    }, logger);
  }
}

module.exports = {
  runCapture, captureSymbol, createProgressThrottle, CAPTURE_STEPS, StoreError, RESUME_KEY, LAST_RUN_KEY,
  RUNS_KEY, PROGRESS_KEY, PROGRESS_TTL_SECONDS, HEARTBEAT_STALE_MS
};
