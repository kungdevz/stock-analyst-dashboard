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

// Captures one symbol. Returns { periods, written }.
// peersOf(symbol, full): optional, returns the symbols of the Peer_Group. Peers' saved records for the
// same calendar period give the peer bands; with fewer than 5 values a metric uses the fixed rule.
async function captureSymbol({ symbol, store, buildFull, now, peersOf, logger = console }) {
  const full = await buildFull(symbol);
  const incoming = normalisePeriods(full?.timeseries || {});
  if (!incoming.length) return { periods: 0, written: 0 };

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

  let peers = [];
  let deps = null;
  try {
    deps = await loadScoring();
    peers = peersOf ? ((await peersOf(symbol, full)) || []).filter((p) => p && p !== symbol) : [];
  } catch (e) {
    logger.error(`capture scoring unavailable for ${symbol}: ${e.message}`);
  }

  let written = 0;
  for (const rec of incoming) {
    const existing = existingBy.get(rec.period);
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
    const { record, changed } = mergePeriod(existing, scored, now());
    if (existing && !changed) continue;
    await viaStore(() => store.periods.put(symbol, rec.period, record));
    written++;
  }
  return { periods: incoming.length, written };
}

const RESUME_KEY = 'capture:resume';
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

// symbols: the Tracked_List (array of symbols).
// Returns { done, failed, failures: [{ symbol, error }], written, resumePointRemains, startedAt, endedAt }.
async function runCapture({ store, buildFull, symbols = [], peersOf, timeBudgetMs = DEFAULT_BUDGET_MS, now = Date.now, logger = console }) {
  const startedAt = now();
  const result = { done: 0, failed: 0, failures: [], written: 0, resumePointRemains: false };
  let resumeSaved = false;
  try {
    const resume = await viaStore(() => store.get(RESUME_KEY, FOREVER_MS)).catch((e) => { throw e.cause || e; });
    resumeSaved = !!resume;
    for (let i = startIndex(symbols, resume); i < symbols.length; i++) {
      const symbol = symbols[i];
      if (now() - startedAt >= timeBudgetMs) {
        await store.put(RESUME_KEY, { symbol, index: i, savedAt: now() });
        resumeSaved = true;
        result.resumePointRemains = true;
        break;
      }
      try {
        const r = await captureSymbol({ symbol, store, buildFull, now, peersOf, logger });
        result.done++;
        result.written += r.written;
      } catch (e) {
        if (e instanceof StoreError) throw e.cause || e; // store outage: abort the run
        result.failed++;
        result.failures.push({ symbol, error: e.message });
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
  }
}

module.exports = { runCapture, captureSymbol, StoreError, RESUME_KEY, LAST_RUN_KEY };