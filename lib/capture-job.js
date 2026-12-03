// Shared Capture_Job setup: used by scripts/capture.mjs (CLI) and the admin routes (lib/admin.js).
//
// createCaptureJob({ store, logger }) returns
//   trackedList({ withSources })  plain array of symbols, or { symbols: [{ symbol, source, lastCapture,
//                                 fiscalYearCount, quarterCount, latestPeriod, market, exchange, lastResult }], total }
//   run({ source, startedBy, onProgress, timeBudgetMs, symbols })  runCapture result; writes the status records
//                                 symbols: optional explicit list (a one-stock re-capture passes [symbol]); the
//                                 Tracked_List is then not built. timeBudgetMs may be Infinity (no budget).
// runCapture (lib/capture.js) writes the Progress_Record and Run_Record. This module adds the Step_Record fields to
// the Progress_Record and keeps the Activity_Log (capture:log). Reads only, except run(): trackedList never writes to any table.
'use strict';
const { createApi } = require('./api');
const { selectPeerGroup } = require('./peer-group');
const { buildTrackedList } = require('./tracked');
const { runCapture, createProgressThrottle, PROGRESS_KEY, PROGRESS_TTL_SECONDS, RUNS_KEY } = require('./capture');
const { marketOf } = require('./market');
const DEFAULT_BUDGET_MS = 240000;
const LOG_KEY = 'capture:log';
const LOG_TTL_SECONDS = 86400;
const MAX_LOG_EVENTS = 200;
const MAX_DETAIL_CHARS = 200;
const FOREVER_MS = Number.MAX_SAFE_INTEGER;
// Text shown in the Step column of the Activity_Log for each capture step and stock result.
const STEP_LABELS = {
  fetching: 'Fetched', peers: 'Peers', splitting: 'Splitting', scoring: 'Scoring',
  merging: 'Merging', writing: 'Writing', done: 'Wrote', failed: 'Failed'
};
// Saved-period summary of one symbol's Period_Records.
function summarisePeriods(records) {
  let fiscalYearCount = 0;
  let quarterCount = 0;
  let latestPeriod = null;
  let latestEnd = '';
  let lastCapture = null;
  for (const r of records || []) {
    if (r.kind === 'annual') fiscalYearCount++;
    else if (r.kind === 'quarterly') quarterCount++;
    if (typeof r.periodEnd === 'string' && r.periodEnd > latestEnd) { latestEnd = r.periodEnd; latestPeriod = r.period; }
    for (const stamp of [r.capturedAt, r.revisedAt, r.scoredAt]) {
      if (typeof stamp === 'string' && stamp && (lastCapture === null || stamp > lastCapture)) lastCapture = stamp;
    }
  }
  return { fiscalYearCount, quarterCount, latestPeriod, lastCapture };
}
// Exchange saved on the Period_Record with the latest period end, or null when none holds one.
function exchangeFromPeriods(records) {
  let best = null;
  for (const r of records || []) {
    if (typeof r.exchange === 'string' && r.exchange && (best === null || String(r.periodEnd) > String(best.periodEnd))) best = r;
  }
  return best ? best.exchange : null;
}
function createCaptureJob({ store, logger = console, now = Date.now }) {
  const api = createApi({ store, logger });
  const buildFull = async (symbol) => {
    const r = await api.full(symbol);
    if (r.status !== 200) throw new Error(r.body?.error || `status ${r.status}`);
    return r.body;
  };
  // Peer_Group of a symbol (same selector as the sector route), for peer-band period scoring.
  const peersOf = async (symbol, full) => {
    const sym = full?.symbol || symbol;
    const ap = full?.summary?.assetProfile || {};
    const region = sym.endsWith('.BK') ? 'th' : (sym.includes('.') ? null : 'us');
    if (!ap.sector || !region) return [];
    const { list: peers } = await selectPeerGroup({ sym, region, sectorName: ap.sector, industry: ap.industry || '', sectorPeers: api.sectorPeers, minPeers: 5, logger });
    return (peers || []).map((p) => p.symbol);
  };
  const tracked = (withSources) => buildTrackedList({
    store, selectPeerGroup, sectorPeers: api.sectorPeers, buildFull, logger, withSources
  });
  // Status of each symbol in the newest Run_Record that has a results list (Requirement 21.8).
  async function lastResults() {
    try {
      const runs = await store.get(RUNS_KEY, FOREVER_MS);
      const withResults = Array.isArray(runs) ? runs.find((r) => Array.isArray(r?.results)) : null;
      return new Map((withResults?.results || []).map((s) => [s.symbol, s]));
    } catch (e) {
      logger.error(`tracked list: last results read failed: ${e.message}`);
      return new Map();
    }
  }
  async function trackedList({ withSources = false } = {}) {
    if (!withSources) return tracked(false);
    const { symbols, sources } = await tracked(true);
    const results = await lastResults();
    const rows = [];
    for (const symbol of symbols) {
      const records = await store.periods.list(symbol);
      const { lastCapture, fiscalYearCount, quarterCount, latestPeriod } = summarisePeriods(records);
      const last = results.get(symbol);
      rows.push({
        symbol, source: sources.get(symbol) || null, lastCapture, fiscalYearCount, quarterCount, latestPeriod,
        market: marketOf(symbol), exchange: exchangeFromPeriods(records) || last?.exchange || null, lastResult: last?.status || null
      });
    }
    return { symbols: rows, total: rows.length };
  }
  // Writes the Step_Record into capture:progress (at once on a step change, else at most once a second) and
  // keeps the Activity_Log in capture:log. Both are best effort: a failed write is logged and the capture goes on.
  function createLiveWriters({ source, timeBudgetMs }) {
    const throttle = createProgressThrottle({ now });
    let base = null;
    let lastKey = null;
    let stepStartedAt = 0;
    let chain = Promise.resolve();
    const put = (key, value, ttl, what) => {
      chain = chain.then(() => store.put(key, value, ttl)).catch((e) => logger.error(`capture ${what} write failed: ${e.message}`));
      return chain;
    };
    let events = [];
    let lastFlushAt = -Infinity;
    const flushLog = (force) => {
      const t = now();
      if (!force && t - lastFlushAt < 1000) return chain;
      lastFlushAt = t;
      return put(LOG_KEY, events, LOG_TTL_SECONDS, 'activity log');
    };
    return {
      // Called before each symbol: remembers the position and counts the step records are built on.
      onProgress(index, symbol, info = {}) {
        base = { startedAt: info.startedAt, index, total: info.total, symbol, source, okCount: info.okCount || 0, failedCount: info.failedCount || 0, writtenCount: info.writtenCount || 0 };
        lastKey = null;
      },
      // Returns the write promise so runCapture can wait for it before it clears the record.
      onStep(step, info = {}) {
        if (!base) return undefined;
        const key = step === 'scoring' ? `scoring:${info.periodIndex}` : step;
        if (key !== lastKey) { lastKey = key; stepStartedAt = now(); }
        if (!throttle.shouldWrite(key)) return undefined;
        const t = now();
        const record = {
          startedAt: base.startedAt, index: base.index, total: base.total, symbol: base.symbol, source: base.source,
          heartbeatAt: t, step, stepStartedAt, market: marketOf(base.symbol), exchange: info.exchange ?? null,
          periodIndex: info.periodIndex ?? null, periodTotal: info.periodTotal ?? null, periodName: info.periodName ?? null,
          okCount: base.okCount, failedCount: base.failedCount, writtenCount: base.writtenCount,
          budgetLeftMs: Number.isFinite(timeBudgetMs) ? Math.max(0, timeBudgetMs - (t - base.startedAt)) : null
        };
        return put(PROGRESS_KEY, record, PROGRESS_TTL_SECONDS, 'progress');
      },
      onLog(event) {
        events = [{
          at: now(), symbol: event.symbol, market: marketOf(event.symbol),
          step: STEP_LABELS[event.step] || event.step, detail: String(event.detail ?? '').slice(0, MAX_DETAIL_CHARS)
        }, ...events].slice(0, MAX_LOG_EVENTS);
        flushLog(false);
      },
      reset: () => put(LOG_KEY, [], LOG_TTL_SECONDS, 'activity log'),
      finish: () => flushLog(true)
    };
  }
  async function run({ source = 'cli', startedBy = null, onProgress, timeBudgetMs = DEFAULT_BUDGET_MS, symbols } = {}) {
    const explicit = Array.isArray(symbols);
    const list = explicit ? symbols : await tracked(false);
    const live = createLiveWriters({ source, timeBudgetMs });
    await live.reset();
    try {
      return await runCapture({
        store, buildFull, symbols: list, peersOf, timeBudgetMs, logger, source, startedBy,
        onProgress: (index, symbol, info) => { live.onProgress(index, symbol, info); if (onProgress) onProgress(index, symbol, info); },
        onStep: live.onStep, onLog: live.onLog,
        oneSymbol: explicit && list.length === 1 ? list[0] : null
      });
    } finally {
      await live.finish();
    }
  }
  return { trackedList, run, buildFull, peersOf };
}
module.exports = { createCaptureJob, summarisePeriods, LOG_KEY };
